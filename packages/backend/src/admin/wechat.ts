// The 公众号 workbench: a day's column 「AI 早报」 (newsletter/wechat-column.ts) with the comments the worker
// has written for it and the editor's changes (wechat_issues), the changes themselves, its cover, the
// entries' illustrations (newsletter/wechat-illustrations.ts), putting it into the 公众号's draft box
// (providers/wechat-mp.ts), the 视频号 edition's voice-over script (newsletter/wechat-video.ts), and the
// recent issues.
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { calendarDate } from "@aihot/contracts/time";
import {
  BGM_SECTIONS,
  DELIVERY_EMOTIONS,
  FALLBACK_GRAPHICS,
  isStoryboardV2,
  SFX_CUES,
  VIDEO_VISUAL_STYLES,
  VISUAL_BEAT_TYPES,
  VISUAL_INTENT_KINDS,
  WECHAT_VIDEO_LIMITS,
  type ResolvedVisualAsset,
  type VideoVisualStyle,
  type WechatVideoRenderSpec,
  type WechatVideoStoryboard,
} from "@aihot/contracts/wechat-video";
import { audit, Conflict } from "../audit.ts";
import { config } from "../config.ts";
import { sql, type Tx } from "../db.ts";
import { enqueue, QUEUES } from "../jobs/queue.ts";
import { WECHAT_COVER_SQUARE, WECHAT_COVER_WIDE, wechatCoverEtag, type WechatCover } from "../media/cards.ts";
import { requestWechatCover } from "../media/request.ts";
import { WECHAT_MIN_ENTRIES, wechatColumn } from "../newsletter/wechat-column.ts";
import { wechatComments } from "../newsletter/wechat-comments.ts";
import { wechatTopics } from "../newsletter/wechat-topics.ts";
import { drawingUnavailable, ILLUSTRATIONS, illustrationJpeg, illustrationSubject, wechatIllustrations, type IllustrationRow } from "../newsletter/wechat-illustrations.ts";
import {
  assembleVideoCandidates,
  printedIssue,
  resolveDailyPlate,
  resolveVideoReading,
  scriptingUnavailable,
  upgradeLegacyScript,
  VIDEO_ENTRIES,
  wechatVideo,
  type WechatVideoRow,
} from "../newsletter/wechat-video.ts";
import { auditStoryboard, normalizePronunciation } from "../newsletter/wechat-video-audit.ts";
import { renderCoverHtml, renderVideoCompositionHtml } from "../newsletter/wechat-video-composition.ts";
import { estimateStoryboardTiming } from "../newsletter/wechat-video-subtitles.ts";
import { saveJpeg } from "../providers/codex.ts";
import { ObjectStoreError } from "../lib/objects.ts";
import { addWechatDraft, updateWechatDraft, uploadWechatArticleImage, uploadWechatImage, WechatApiError, wechatConfigured, type WechatDraftArticle } from "../providers/wechat-mp.ts";
import { SITE } from "@aihot/site";
import { isWechatTheme, wechatArticle, WECHAT_DIGEST_MAX, WECHAT_THEMES, WECHAT_TITLE_MAX, type WechatArticle, type WechatEdits } from "../newsletter/wechat.ts";

export type WechatExport =
  | { date: string; status: "no_report" | "empty" }
  | { date: string; status: "not_ready"; reason: string }
  | {
      date: string; status: "ready"; minimum: number; revision: number; edits: WechatEdits; article: WechatArticle;
      limits: { title: number; digest: number }; themes: Array<{ key: string; label: string }>;
      /** The cover's address; it changes with the cover's content. */
      coverUrl: string;
      /** Whether drafts can be pushed from here, and the last push of this issue; `imagesChanged`: an illustration changed since. */
      push: { enabled: boolean; configured: boolean; pushedAt: string | null; pushedRevision: number | null; pushedBy: string | null; imagesChanged: boolean };
      /** The entries' illustrations by entry key, and why the worker cannot draw here (null when it can). */
      illustrations: Record<string, WechatIllustration>;
      drawingUnavailable: string | null;
      /** The 视频号 edition's script, why the worker cannot write one here (null when it can), and how many entries it speaks. */
      video: Omit<WechatVideoRow, "request"> | null;
      videoUnavailable: string | null;
      videoEntries: number;
    };

export interface WechatIllustration {
  status: IllustrationRow["status"];
  origin: IllustrationRow["origin"];
  prompt: string | null;
  error: string | null;
  /** The page a found picture is from. */
  credit: string | null;
  /** The picture the article prints now (kept while a new one is found or drawn); null before the first. */
  url: string | null;
  requestedBy: string | null;
  updatedAt: string;
}

export interface WechatIssueRow {
  date: string; issueNumber: number; edited: boolean; updatedAt: string | null; updatedBy: string | null; comments: number; pushedAt: string | null;
}

interface Stored {
  edits: WechatEdits;
  revision: number;
  push: Pushed | null;
}

/** The issue's last push into the draft box; `images`, the fingerprint of the illustrations it carried. */
interface Pushed { draftMediaId: string; coverMediaId: string; coverEtag: string; at: string; revision: number; by: string; images?: string }

const THEMES = Object.entries(WECHAT_THEMES).map(([key, t]) => ({ key, label: t.label }));
/** Longest text an editor may keep in one field; the column is a digest, not an essay. */
const FIELD_MAX = 2000;
/** Longest description of what to draw. */
const PROMPT_MAX = 500;

function dateKey(date: string | undefined): string {
  const key = date || calendarDate(Date.now(), config.reportTimeZone);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) throw Object.assign(new Error("date must be YYYY-MM-DD"), { statusCode: 400 });
  return key;
}

const NONE: Stored = { edits: {}, revision: 0, push: null };

async function stored(key: string): Promise<Stored> {
  const [row] = await sql<Stored[]>`
    SELECT edits, revision, push FROM wechat_issues WHERE report_key = ${key}`;
  return row ?? NONE;
}

/** A found picture's site, without www. */
function creditHost(page: string): string {
  try {
    return new URL(page).hostname.replace(/^www\./, "");
  } catch {
    return page;
  }
}

/** The line under a picture: where a found one is from, or that it was drawn and of what; none under an upload. */
function caption(picture: IllustrationRow | undefined): string | null {
  if (picture?.credit) return `图源：${creditHost(picture.credit)}`;
  if (picture?.origin === "drawn") return picture.prompt ? `AI 绘制：${picture.prompt}` : "AI 绘制";
  return null;
}

/** Where the workbench loads an illustration from; the file name in it changes with the picture. */
const illustrationUrl = (key: string, entry: string, file: string) =>
  `/api/admin/wechat/${key}/illustration.jpg?entry=${encodeURIComponent(entry)}&v=${file.slice(0, 12)}`;

async function issue(key: string) {
  const column = await wechatColumn(key);
  if (column.status !== "ready") return column;
  const [row, comments, illustrations, video, topics] = await Promise.all([stored(key), wechatComments(key), wechatIllustrations(key), wechatVideo(key), wechatTopics(key)]);
  const { edits, revision } = row;
  /** The article with the illustrations printed from `images` (entry key to address), each over its caption. */
  const render = (images: ReadonlyMap<string, string>) => wechatArticle(column.report, column.extra, comments, edits,
    new Map([...images].map(([entry, src]) => [entry, { src, caption: caption(illustrations.get(entry)) }])), topics ?? undefined);
  const files = new Map([...illustrations].flatMap(([entry, r]) => (r.file ? [[entry, r.file] as const] : [])));
  const article = render(new Map([...files].map(([entry, file]) => [entry, illustrationUrl(key, entry, file)])));
  // The cover leads with the first entry printed, so reordering the issue changes it.
  const cover: WechatCover = { date: key, issueNumber: column.report.issueNumber, headline: article.entries.find((e) => !e.hidden)?.title ?? "", theme: article.theme };
  const shown = article.entries.filter((e) => !e.hidden && files.has(e.key)).map((e) => `${e.key}=${files.get(e.key)}`);
  const imagesEtag = createHash("sha256").update(shown.join("\n")).digest("hex").slice(0, 16);
  return { status: "ready" as const, edits, revision, article, cover, row, illustrations, render, imagesEtag, video };
}

export async function wechatExport(date?: string): Promise<WechatExport> {
  const key = dateKey(date);
  const found = await issue(key);
  if (found.status === "not_ready") return { date: key, status: "not_ready", reason: found.reason };
  if (found.status !== "ready") return { date: key, status: found.status };
  return {
    date: key, status: "ready", minimum: WECHAT_MIN_ENTRIES, revision: found.revision, edits: found.edits, article: found.article,
    limits: { title: WECHAT_TITLE_MAX, digest: WECHAT_DIGEST_MAX }, themes: THEMES,
    coverUrl: `/api/admin/wechat/${key}/cover.png?v=${wechatCoverEtag(found.cover)}`,
    push: {
      enabled: config.wechatDraftEnabled, configured: wechatConfigured(),
      pushedAt: found.row.push?.at ?? null, pushedRevision: found.row.push?.revision ?? null, pushedBy: found.row.push?.by ?? null,
      imagesChanged: !!found.row.push && (found.row.push.images ?? EMPTY_IMAGES) !== found.imagesEtag,
    },
    illustrations: Object.fromEntries([...found.illustrations].map(([entry, r]) => [entry, {
      status: r.status, origin: r.origin, prompt: r.prompt, error: r.error, credit: r.credit, url: r.file ? illustrationUrl(key, entry, r.file) : null,
      requestedBy: r.requestedBy, updatedAt: r.updatedAt,
    }])),
    drawingUnavailable: drawingUnavailable(),
    video: found.video && { status: found.video.status, script: found.video.script, error: found.video.error, requestedBy: found.video.requestedBy, editedBy: found.video.editedBy, updatedAt: found.video.updatedAt },
    videoUnavailable: scriptingUnavailable(),
    videoEntries: VIDEO_ENTRIES,
  };
}

/** The fingerprint of an issue printed without illustrations (and of pushes made before they existed). */
const EMPTY_IMAGES = createHash("sha256").update("").digest("hex").slice(0, 16);

/** The issue's cover as PNG bytes; null when the day has no column to cover. */
export async function wechatCoverPng(date: string): Promise<Buffer | null> {
  const found = await issue(dateKey(date));
  return found.status === "ready" ? await requestWechatCover(found.cover) : null;
}

const bad = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

function text(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || Array.from(value).length > FIELD_MAX) throw bad(`${name} must be text of at most ${FIELD_MAX} characters`);
  return value;
}

function keys(value: unknown, name: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 200 || !value.every((k) => typeof k === "string")) throw bad(`${name} must be a list of entry keys`);
  return [...new Set(value as string[])];
}

/** An object of at most 200 values, each checked by `check`; undefined when absent or empty. */
function byKey<T>(value: unknown, name: string, check: (v: unknown) => T): Record<string, T> | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length > 200) throw bad(`${name} must be an object`);
  const out = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, check(v)]));
  return Object.keys(out).length ? out : undefined;
}

/** The edits as the workbench sent them, checked field by field; unknown fields are dropped. */
export function checkEdits(input: unknown): WechatEdits {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw bad("edits must be an object");
  const e = input as Record<string, unknown>;
  if (e.theme !== undefined && !isWechatTheme(e.theme)) throw bad("unknown theme");
  const entries: NonNullable<WechatEdits["entries"]> = {};
  if (e.entries !== undefined) {
    if (!e.entries || typeof e.entries !== "object" || Array.isArray(e.entries) || Object.keys(e.entries).length > 200) throw bad("entries must be an object by entry key");
    for (const [k, v] of Object.entries(e.entries as Record<string, Record<string, unknown>>)) {
      if (!v || typeof v !== "object") throw bad("an entry edit must be an object");
      const one = { title: text(v.title, "title"), body: text(v.body, "body"), comment: text(v.comment, "comment"), followUpNote: text(v.followUpNote, "followUpNote") };
      const kept = Object.fromEntries(Object.entries(one).filter(([, x]) => x !== undefined));
      if (Object.keys(kept).length) entries[k] = kept;
    }
  }
  const out: WechatEdits = {
    title: text(e.title, "title"), digest: text(e.digest, "digest"), theme: e.theme as WechatEdits["theme"],
    order: keys(e.order, "order"), hidden: keys(e.hidden, "hidden"), entries: Object.keys(entries).length ? entries : undefined,
    topicTitles: byKey(e.topicTitles, "topicTitles", (v) => text(v, "topic title")!),
    topicOf: byKey(e.topicOf, "topicOf", (v) => {
      if (!Number.isInteger(v) || (v as number) < -1 || (v as number) > 20) throw bad("a topic must be its place in the topics, or -1");
      return v as number;
    }),
  };
  return Object.fromEntries(Object.entries(out).filter(([, x]) => x !== undefined)) as WechatEdits;
}

/** Replaces the issue's edits when `revision` is still the stored one; the next revision is returned. */
export async function saveWechatEdits(date: string, input: { revision?: unknown; edits?: unknown }, actor: string): Promise<{ revision: number }> {
  const key = dateKey(date);
  const edits = checkEdits(input.edits);
  if (!Number.isInteger(input.revision)) throw bad("revision is required");
  return sql.begin(async (tx) => {
    const [before] = await tx<{ edits: WechatEdits; revision: number }[]>`SELECT edits, revision FROM wechat_issues WHERE report_key = ${key} FOR UPDATE`;
    if ((before?.revision ?? 0) !== input.revision) throw new Conflict("这一期在别处改过了，请刷新后再改。");
    const [row] = await tx<{ revision: number }[]>`
      INSERT INTO wechat_issues (report_key, edits, revision, updated_at, updated_by) VALUES (${key}, ${tx.json(edits as never)}, 1, now(), ${actor})
      ON CONFLICT (report_key) DO UPDATE SET edits = EXCLUDED.edits, revision = wechat_issues.revision + 1, updated_at = now(), updated_by = EXCLUDED.updated_by
      RETURNING revision`;
    await audit(actor, "wechat.edit", `wechat:${key}`, null, before?.edits ?? null, edits, { db: tx });
    return { revision: row!.revision };
  });
}

/** The printed or hidden entry `entry` of the day's column; 404 when there is none. */
async function columnEntry(key: string, entry: unknown) {
  if (typeof entry !== "string" || !entry) throw bad("entry is required");
  const found = await issue(key);
  if (found.status !== "ready") throw new Conflict("这一天没有可以配图的早报。");
  const one = found.article.entries.find((e) => e.key === entry);
  if (!one) throw Object.assign(new Error("no such entry in this issue"), { statusCode: 404 });
  return { found, entry: one };
}

/** Work on a picture still under way; work that has not moved for this long was lost with its worker. */
const DRAWING_STALE_MS = 15 * 60_000;

type Entry = WechatArticle["entries"][number];
const working = (row: { status: string; updated_at: Date } | undefined) =>
  !!row && (row.status === "queued" || row.status === "drawing") && Date.now() - row.updated_at.getTime() < DRAWING_STALE_MS;

/** Queues the work on one entry's picture inside `tx`; false when that entry's picture is already being worked on. */
async function queueIllustration(tx: Tx, key: string, entry: Entry, mode: "find" | "draw", prompt: string | null, actor: string): Promise<string | null> {
  const [before] = await tx<{ status: string; origin: string; file: string | null; prompt: string | null; updated_at: Date }[]>`
    SELECT status, origin, file, prompt, updated_at FROM wechat_illustrations WHERE report_key = ${key} AND entry_key = ${entry.key} FOR UPDATE`;
  if (working(before)) return null;
  const request = randomUUID();
  await tx`
    INSERT INTO wechat_illustrations (report_key, entry_key, status, origin, prompt, request, requested_by)
    VALUES (${key}, ${entry.key}, 'queued', ${mode === "find" ? "source" : "drawn"}, ${prompt}, ${request}, ${actor})
    ON CONFLICT (report_key, entry_key) DO UPDATE SET status = 'queued', origin = EXCLUDED.origin, prompt = EXCLUDED.prompt, request = EXCLUDED.request,
      error = NULL, requested_by = EXCLUDED.requested_by, updated_at = now()`;
  await enqueue(QUEUES.illustrate, { date: key, entry: entry.key, request, subject: illustrationSubject(entry, prompt), mode, kept: before?.file ? before.origin : null },
    // The queue holds one waiting job per key ("short"): one per entry, so other entries queue behind it.
    { singletonKey: `${key}:${entry.key}` }, tx);
  await audit(actor, mode === "find" ? "wechat.illustration.find" : "wechat.illustrate", `wechat:${key}`, null,
    before ? { entry: entry.key, prompt: before.prompt } : null, { entry: entry.key, prompt }, { db: tx });
  return request;
}

/**
 * Asks the worker for the entry's illustration: to find one (`mode` "find"; the entry's reports first,
 * then the web) or to draw one, of `prompt` or else of the entry itself. The picture already there stays
 * until the new one is ready. One piece of work per entry at a time.
 */
export async function requestWechatIllustration(date: string, input: { entry?: unknown; prompt?: unknown; mode?: unknown }, actor: string): Promise<{ request: string }> {
  const key = dateKey(date);
  const mode = input.mode === undefined ? "draw" : input.mode;
  if (mode !== "find" && mode !== "draw") throw bad("mode must be find or draw");
  if (mode === "draw") {
    const unavailable = drawingUnavailable();
    if (unavailable) throw new Conflict(unavailable);
  }
  const { entry } = await columnEntry(key, input.entry);
  const raw = input.prompt === undefined || input.prompt === null ? "" : input.prompt;
  if (typeof raw !== "string" || Array.from(raw).length > PROMPT_MAX) throw bad(`prompt must be text of at most ${PROMPT_MAX} characters`);
  const prompt = raw.trim() || null;
  const request = await sql.begin((tx) => queueIllustration(tx, key, entry, mode, prompt, actor));
  if (!request) throw new Conflict("这一条的配图正在找或正在画，等它完成再试。");
  return { request };
}

/** Asks the worker to find a picture for every printed entry that has none and none under way. */
export async function findWechatIllustrations(date: string, actor: string): Promise<{ queued: number }> {
  const key = dateKey(date);
  const found = await issue(key);
  if (found.status !== "ready") throw new Conflict("这一天没有可以配图的早报。");
  const wanted = found.article.entries.filter((e) => !e.hidden && !found.illustrations.get(e.key)?.file);
  let queued = 0;
  await sql.begin(async (tx) => {
    for (const entry of wanted) if (await queueIllustration(tx, key, entry, "find", null, actor)) queued++;
  });
  return { queued };
}

/** Puts the editor's own picture under the entry, in place of any drawn one (a drawing under way is dropped). */
export async function uploadWechatIllustration(date: string, input: { entry?: unknown; image: Buffer }, actor: string): Promise<{ ok: true }> {
  const key = dateKey(date);
  const { entry } = await columnEntry(key, input.entry);
  let saved;
  try {
    saved = await saveJpeg(input.image, ILLUSTRATIONS);
  } catch (error) {
    if (error instanceof ObjectStoreError) throw error;
    throw bad("这张图片读不出来，换一张 PNG、JPEG 或 WebP。");
  }
  await sql.begin(async (tx) => {
    await tx`
      INSERT INTO wechat_illustrations (report_key, entry_key, status, origin, request, file, requested_by)
      VALUES (${key}, ${entry.key}, 'done', 'uploaded', ${randomUUID()}, ${saved.file}, ${actor})
      ON CONFLICT (report_key, entry_key) DO UPDATE SET status = 'done', origin = 'uploaded', prompt = NULL, request = EXCLUDED.request,
        file = EXCLUDED.file, credit = NULL, error = NULL, receipt_id = NULL, wechat_url = NULL, requested_by = EXCLUDED.requested_by, updated_at = now()`;
    await audit(actor, "wechat.illustration.upload", `wechat:${key}`, null, null, { entry: entry.key, file: saved.file }, { db: tx });
  });
  return { ok: true };
}

/** Takes the entry's illustration out of the article; a drawing under way is dropped. */
export async function removeWechatIllustration(date: string, entry: unknown, actor: string): Promise<{ removed: boolean }> {
  const key = dateKey(date);
  if (typeof entry !== "string" || !entry) throw bad("entry is required");
  return sql.begin(async (tx) => {
    const [gone] = await tx<{ file: string | null; origin: string }[]>`
      DELETE FROM wechat_illustrations WHERE report_key = ${key} AND entry_key = ${entry} RETURNING file, origin`;
    if (gone) await audit(actor, "wechat.illustration.remove", `wechat:${key}`, null, { entry, ...gone }, null, { db: tx });
    return { removed: !!gone };
  });
}

/** The entry's illustration as JPEG bytes; null without one. */
export function wechatIllustrationJpeg(date: string, entry: string): Promise<Buffer | null> {
  return illustrationJpeg(dateKey(date), entry);
}

/** The latest dailies, newest first, with whether the workbench changed them and how many comments they have. */
export async function wechatIssues(limit = 30): Promise<{ rows: WechatIssueRow[] }> {
  const rows = await sql<WechatIssueRow[]>`
    SELECT r.key AS date, (row_number() OVER (ORDER BY r.key))::int AS "issueNumber", (w.report_key IS NOT NULL AND w.edits <> '{}'::jsonb) AS edited,
           w.updated_at AS "updatedAt", w.updated_by AS "updatedBy",
           (SELECT count(*)::int FROM wechat_comments c WHERE c.report_key = r.key) AS comments, w.push->>'at' AS "pushedAt"
    FROM reports r LEFT JOIN wechat_issues w ON w.report_key = r.key
    WHERE r.kind = 'daily' ORDER BY r.key DESC LIMIT ${Math.min(Math.max(limit, 1), 100)}`;
  return { rows };
}

/** A script still being written; one that has not moved for this long was lost with its worker. */
const SCRIPTING_STALE_MS = 10 * 60_000;

/** Asks the worker for a new voice-over script of the issue as it stands; it replaces the stored one when ready. */
export async function requestWechatVideoScript(date: string, actor: string): Promise<{ request: string }> {
  const key = dateKey(date);
  const unavailable = scriptingUnavailable();
  if (unavailable) throw new Conflict(unavailable);
  const found = await issue(key);
  if (found.status !== "ready") throw new Conflict("这一天没有可以做视频的早报。");
  const request = randomUUID();
  await sql.begin(async (tx) => {
    const [before] = await tx<{ status: string; updated_at: Date }[]>`SELECT status, updated_at FROM wechat_videos WHERE report_key = ${key} FOR UPDATE`;
    if (before && (before.status === "queued" || before.status === "writing") && Date.now() - before.updated_at.getTime() < SCRIPTING_STALE_MS) {
      throw new Conflict("口播稿正在写，等它写完再重写。");
    }
    await tx`
      INSERT INTO wechat_videos (report_key, status, request, requested_by) VALUES (${key}, 'queued', ${request}, ${actor})
      ON CONFLICT (report_key) DO UPDATE SET status = 'queued', request = EXCLUDED.request, error = NULL, requested_by = EXCLUDED.requested_by, updated_at = now()`;
    await enqueue(QUEUES.videoScript, { date: key, request }, {}, tx);
    await audit(actor, "wechat.video.request", `wechat:${key}`, null, null, { request }, { db: tx });
  });
  return { request };
}

const boundedText = (max: number) => z.string().refine((s) => Array.from(s).length <= max, { message: `must be at most ${max} characters` });

const StoryboardEditSchema = z.object({
  schemaVersion: z.literal(2).default(2),
  visualStyle: z.enum(VIDEO_VISUAL_STYLES).optional(),
  archetype: z.enum(["headline_deep_dive", "thematic_clash", "big_release_special"]),
  episodeThesis: boundedText(200),
  targetDurationSec: z.number().min(10).max(300).optional(),
  bgmProfile: z.object({
    genre: boundedText(60),
    bpm: z.number().int().min(60).max(180),
    moodArc: boundedText(200),
  }),
  cover: z.object({
    eyebrow: boundedText(30),
    hookHeadline: boundedText(WECHAT_VIDEO_LIMITS.coverHeadlineMax),
    headlineLines: z.tuple([boundedText(20), boundedText(20)]).optional(),
    highlightWord: boundedText(24).optional(),
    teaserStrip: boundedText(60),
    entryKey: z.string().nullable(),
    artPrompt: boundedText(800).optional(),
  }),
  beats: z.array(z.object({
    id: z.string().min(1).max(48),
    section: z.enum(["hook", "lead", "co_lead", "rapid", "egg", "closing"]),
    type: z.enum(VISUAL_BEAT_TYPES),
    entryKey: z.string().nullable(),
    kicker: boundedText(24),
    roleLabel: boundedText(28).optional(),
    headline: boundedText(WECHAT_VIDEO_LIMITS.headlineMax).optional(),
    subline: boundedText(64).optional(),
    colorMood: z.enum(["brand_default", "heat_alert", "cool_analytical", "wry_contrast"]),
    narrationDisplay: boundedText(WECHAT_VIDEO_LIMITS.narrationMax).refine((s) => s.trim().length > 0, { message: "narrationDisplay is required" }),
    narrationSpoken: boundedText(WECHAT_VIDEO_LIMITS.narrationMax + 80).optional(),
    pronunciationHints: z.array(z.object({ display: boundedText(80), spoken: boundedText(120) })).max(20).default([]),
    highlightKeywords: z.array(boundedText(32)).max(WECHAT_VIDEO_LIMITS.maxKeywords).default([]),
    delivery: z.object({
      emotion: z.enum(DELIVERY_EMOTIONS),
      pace: z.enum(["fast", "medium", "measured"]),
      pauseBeforeMs: z.number().int().min(0).max(2000),
      pauseAfterMs: z.number().int().min(0).max(2000),
      instructOverride: boundedText(160).optional(),
    }),
    sfxCue: z.enum(SFX_CUES),
    bgmSection: z.enum(BGM_SECTIONS),
    metric: z.object({
      value: boundedText(28),
      unit: boundedText(20).optional(),
      label: boundedText(40),
      delta: boundedText(28).optional(),
      sentiment: z.enum(["up", "alert", "neutral"]).optional(),
      series: z.array(z.number().finite()).max(16).optional(),
    }).optional(),
    comparison: z.object({
      beforeLabel: boundedText(28),
      beforeText: boundedText(48),
      afterLabel: boundedText(28),
      afterText: boundedText(48),
      verdict: boundedText(36).optional(),
    }).optional(),
    quote: z.object({
      text: boundedText(100),
      attribution: boundedText(48),
      role: boundedText(36).optional(),
    }).optional(),
    bullets: z.array(boundedText(36)).max(WECHAT_VIDEO_LIMITS.maxBullets).optional(),
    entities: z.array(z.object({ name: boundedText(36), role: boundedText(28).optional(), highlight: z.boolean().optional() })).max(6).optional(),
    sourceEvidence: z.object({
      domain: boundedText(80),
      sourceName: boundedText(56),
      firstParty: z.boolean(),
      otherSources: z.number().int().min(0).optional(),
      highlightExcerpt: boundedText(100).optional(),
      focusBand: z.object({ yPct: z.number().min(0).max(100), hPct: z.number().min(1).max(100) }).optional(),
    }).optional(),
    cta: z.object({
      question: boundedText(72),
      options: z.tuple([boundedText(24), boundedText(24)]).optional(),
      siteLabel: boundedText(48),
      footerNote: boundedText(72),
    }).optional(),
    visualIntent: z.object({
      kind: z.enum(VISUAL_INTENT_KINDS),
      prompt: boundedText(800).optional(),
      motionPrompt: boundedText(400).optional(),
      fallbackGraphic: z.enum(FALLBACK_GRAPHICS),
      sourceAssetRef: z.object({
        kind: z.enum(["illustration", "article_media", "article_video", "preview"]),
        ref: boundedText(500),
        credit: boundedText(500).nullable().optional(),
      }).optional(),
    }),
  })).min(1).max(WECHAT_VIDEO_LIMITS.maxBeats),
  publishing: z.object({
    debateQuestion: boundedText(100),
    pinnedComment: boundedText(WECHAT_VIDEO_LIMITS.pinnedCommentMax),
    hashtags: z.array(boundedText(36)).max(12),
    caption: boundedText(WECHAT_VIDEO_LIMITS.captionMax),
  }),
});

/** Validates an editor's v2 storyboard payload and syncs pronunciation hints cleanly. */
export function checkWechatVideoStoryboard(input: unknown, base: WechatVideoStoryboard): WechatVideoStoryboard {
  const parsed = StoryboardEditSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw bad(`${first?.path.join(".") || "script"}: ${first?.message ?? "invalid storyboard"}`);
  }
  const data = parsed.data;
  const beats = data.beats.map((b) => {
    const display = b.narrationDisplay.trim();
    const { narrationSpoken, pronunciationHints } = normalizePronunciation(display, b.narrationSpoken, b.pronunciationHints);
    return {
      ...b,
      narrationDisplay: display,
      narrationSpoken,
      pronunciationHints,
    };
  });
  const visualStyle = data.visualStyle ?? base.visualStyle;
  return {
    schemaVersion: 2,
    ...(visualStyle ? { visualStyle } : {}),
    archetype: data.archetype,
    episodeThesis: data.episodeThesis.trim(),
    targetDurationSec: data.targetDurationSec ?? base.targetDurationSec,
    bgmProfile: data.bgmProfile,
    cover: {
      ...data.cover,
      ...(data.cover.highlightWord?.trim() ? { highlightWord: data.cover.highlightWord.trim() } : { highlightWord: undefined }),
    },
    beats,
    publishing: {
      ...data.publishing,
      hashtags: data.publishing.hashtags.map((h) => "#" + h.trim().replace(/^#+/, "")).filter((h) => h.length > 1),
    },
    meta: base.meta,
  };
}

/**
 * Replaces the finished v2 storyboard with the editor's edits, re-running the deterministic quality
 * auditor against live issue evidence so scores & warnings stay accurate in the Storyboard Studio.
 */
export async function saveWechatVideoScript(date: string, input: { script?: unknown }, actor: string): Promise<{ ok: true; script: WechatVideoStoryboard }> {
  const key = dateKey(date);
  if (!input.script || typeof input.script !== "object") throw bad("script must be a storyboard object");
  const printedNow = await printedIssue(key);
  const candidates = printedNow ? await assembleVideoCandidates(key, printedNow) : [];
  const byKey = new Map(candidates.map((c) => [c.key, c]));

  const saved = await sql.begin(async (tx) => {
    const [before] = await tx<{ status: string; script: unknown }[]>`SELECT status, script FROM wechat_videos WHERE report_key = ${key} FOR UPDATE`;
    // A failed rewrite keeps the script before it, which stays editable; one under way would replace the edits.
    if (!before?.script || before.status === "queued" || before.status === "writing") throw new Conflict("口播稿还没写好，等它写完再改。");
    const base = isStoryboardV2(before.script) ? before.script : upgradeLegacyScript(key, before.script as never);
    let next = checkWechatVideoStoryboard(input.script, base);
    if (printedNow) {
      const auditRes = auditStoryboard(next, byKey, {
        date: key,
        issueNumber: printedNow.issueNumber,
        site: new URL(printedNow.article.readMoreUrl).host,
      });
      next = {
        ...next,
        targetDurationSec: auditRes.report.estimatedDurationSec,
        meta: {
          ...next.meta,
          qualityReport: { ...auditRes.report, repairedBeats: next.meta.qualityReport.repairedBeats },
        },
      };
    }
    await tx`UPDATE wechat_videos SET script = ${tx.json(next as never)}, edited_by = ${actor}, updated_at = now() WHERE report_key = ${key}`;
    await audit(actor, "wechat.video.edit", `wechat:${key}`, null, before.script, next, { db: tx });
    return next;
  });
  return { ok: true as const, script: saved };
}

const PREVIEW_FONTS = {
  sans400: "/api/admin/wechat/video-font/noto-sans-sc-400.ttf",
  sans700: "/api/admin/wechat/video-font/noto-sans-sc-700.ttf",
  displaySerif: "/media/fonts/InstrumentSerif-Italic.woff2",
  displayNumerals: "/media/fonts/BigShouldersDisplay-800-numerals.woff2",
} as const;

function normalizeVisualStyle(raw: unknown): VideoVisualStyle | undefined {
  if (raw === "editorial_plate" || raw === "editorial") return "editorial_plate";
  if (raw === "obsidian") return "obsidian";
  return undefined;
}

async function previewSpecFor(date: string, draftScript?: unknown, visualStyleOverride?: VideoVisualStyle): Promise<{
  spec: WechatVideoRenderSpec;
  assets: Record<string, ResolvedVisualAsset>;
  coverAsset: { src: string; aspectRatio?: number } | null;
} | null> {
  const key = dateKey(date);
  const [storedRow, printedNow] = await Promise.all([wechatVideo(key), printedIssue(key)]);
  if (!printedNow) return null;

  let storyboard: WechatVideoStoryboard | null = storedRow?.script ?? null;
  if (draftScript !== undefined && draftScript !== null) {
    const fallbackBase: WechatVideoStoryboard = storyboard ?? {
      schemaVersion: 2,
      archetype: "headline_deep_dive",
      episodeThesis: "",
      targetDurationSec: 75,
      bgmProfile: { genre: "modern_tech_pulse", bpm: 110, moodArc: "steady" },
      cover: { eyebrow: "AI 早报", hookHeadline: "今日 AI 早报", teaserStrip: "", entryKey: null },
      beats: [],
      publishing: { debateQuestion: "", pinnedComment: "", hashtags: ["#AI早报"], caption: "" },
      meta: {
        curationDecisions: [],
        qualityReport: { overallScore: 0, dimensions: { hookStrength: 0, insightDensity: 0, audioNaturalness: 0, visualVariety: 0, factGrounding: 0 }, hardViolations: [], warnings: [], repairedBeats: [], estimatedDurationSec: 75 },
        promptVersions: { plan: "preview", storyboard: "preview" },
        receiptIds: [],
      },
    };
    storyboard = checkWechatVideoStoryboard(draftScript, fallbackBase);
  }
  if (!storyboard) return null;

  const [candidates, plate, reading] = await Promise.all([
    assembleVideoCandidates(key, printedNow),
    resolveDailyPlate(key, "public"),
    resolveVideoReading(),
  ]);
  const byKey = new Map(candidates.map((c) => [c.key, c]));
  const beats = storyboard.beats.filter((b) => b.section === "hook" || b.section === "closing" || !b.entryKey || byKey.has(b.entryKey));
  const seen = new Set<string>();
  const stories: WechatVideoRenderSpec["stories"] = [];
  for (const b of beats) {
    if (!b.entryKey || seen.has(b.entryKey)) continue;
    const cand = byKey.get(b.entryKey);
    if (!cand) continue;
    seen.add(b.entryKey);
    stories.push({
      key: cand.key,
      role: b.section === "co_lead" ? "co_lead" : b.section === "rapid" ? "rapid_hit" : b.section === "egg" ? "egg" : "lead",
      title: cand.title,
      section: cand.section,
      sourceName: cand.sourceName,
      firstParty: cand.firstParty,
      otherSources: cand.otherSources ?? 0,
      hotRank: cand.hotRank,
      heat: cand.heat,
      trend: cand.trend,
      sourceUrl: cand.sourceUrl,
      sourceIconUrl: cand.sourceIconUrl,
      hasIllustration: cand.hasIllustration,
      illustrationOrigin: cand.illustrationOrigin,
      illustrationCredit: cand.illustrationCredit,
      sourceMedia: cand.sourceMedia,
    });
  }

  const assets: Record<string, ResolvedVisualAsset> = {};
  for (const b of beats) {
    if (!b.entryKey) continue;
    const illus = printedNow.illustrations.get(b.entryKey);
    if (illus?.file) {
      assets[b.id] = {
        kind: "image",
        src: illustrationUrl(key, b.entryKey, illus.file),
        isDocumentOrChart: b.type === "source_evidence" || illus.origin === "source",
        credit: illus.credit,
      };
    }
  }
  const coverIllus = storyboard.cover.entryKey ? printedNow.illustrations.get(storyboard.cover.entryKey) : undefined;
  const coverAsset = coverIllus?.file ? { src: illustrationUrl(key, storyboard.cover.entryKey!, coverIllus.file) } : null;

  const visualStyle = visualStyleOverride ?? storyboard.visualStyle ?? "editorial_plate";
  return {
    spec: {
      ...storyboard,
      visualStyle,
      date: key,
      issueNumber: printedNow.issueNumber,
      theme: printedNow.article.theme,
      site: new URL(printedNow.article.readMoreUrl).host,
      stories,
      beats,
      plate,
      reading,
    },
    assets,
    coverAsset,
  };
}

/** Admin-only instant interactive HTML preview of the storyboard (zero LLM calls, works offline). */
export async function previewWechatVideoHtml(
  date: string,
  input: { script?: unknown; showSafeOverlay?: boolean; visualStyle?: unknown } = {},
): Promise<{ html: string; durationSec: number; beats: Array<{ beatId: string; start: number; end: number }> } | null> {
  const ctx = await previewSpecFor(date, input.script, normalizeVisualStyle(input.visualStyle));
  if (!ctx) return null;
  const timing = estimateStoryboardTiming(ctx.spec.beats);
  const html = renderVideoCompositionHtml(ctx.spec, timing, {
    mode: "preview",
    fonts: PREVIEW_FONTS,
    assets: ctx.assets,
    coverAsset: ctx.coverAsset,
    showSafeOverlay: input.showSafeOverlay ?? true,
  });
  return {
    html,
    durationSec: timing.duration,
    beats: timing.beats.map((b) => ({ beatId: b.beatId, start: b.start, end: b.end })),
  };
}

/** Admin-only instant HTML preview of the dedicated 9:16 / 3:4 / 6:7 magazine cover (zero LLM calls). */
export async function previewWechatVideoCoverHtml(
  date: string,
  input: { script?: unknown; cropMode?: unknown; visualStyle?: unknown } = {},
): Promise<{ html: string } | null> {
  const ctx = await previewSpecFor(date, input.script, normalizeVisualStyle(input.visualStyle));
  if (!ctx) return null;
  const cropMode = input.cropMode === "3:4" || input.cropMode === "6:7" ? input.cropMode : "9:16";
  const html = renderCoverHtml(ctx.spec, {
    mode: "preview",
    fonts: PREVIEW_FONTS,
    coverAsset: ctx.coverAsset,
    cropMode,
  });
  return { html };
}

/** The draft API's own limit on an article's body, in characters. */
const CONTENT_MAX = 20_000;

/**
 * Puts the issue as it stands into the 公众号's draft box: a new draft the first time, the same draft
 * afterwards, and a new one again once that draft is gone (published or deleted in the backend). The
 * cover is uploaded again only when it changed.
 */
export async function pushWechatDraft(date: string, actor: string): Promise<{ action: "created" | "updated" | "recreated"; revision: number }> {
  const key = dateKey(date);
  if (!config.wechatDraftEnabled) throw new Conflict("推送草稿没有打开（WECHAT_DRAFT_ENABLED）。");
  if (!wechatConfigured()) throw new Conflict("没有配置公众号的 WECHAT_APPID 和 WECHAT_APPSECRET。");
  const found = await issue(key);
  if (found.status !== "ready") throw new Conflict("这一天没有可以推送的早报。");
  const { cover, row, revision, illustrations } = found;
  if (Array.from(found.article.title).length > WECHAT_TITLE_MAX) throw bad(`标题超过 ${WECHAT_TITLE_MAX} 字，公众号不收，请先改短。`);
  if (Array.from(found.article.digest).length > WECHAT_DIGEST_MAX) throw bad(`摘要超过 ${WECHAT_DIGEST_MAX} 字，请先改短。`);
  const etag = wechatCoverEtag(cover);
  let coverId: string;
  let mediaId = row.push?.draftMediaId ?? null;
  let action: "created" | "updated" | "recreated" = "created";
  try {
    coverId = row.push?.coverEtag === etag
      ? row.push.coverMediaId
      : await uploadWechatImage(await requestWechatCover(cover), `ai-zaobao-${key}.png`);
    // The body prints its pictures from the 公众号's own addresses; each picture is uploaded once.
    const images = new Map<string, string>();
    for (const e of found.article.entries) {
      const picture = illustrations.get(e.key);
      if (e.hidden || !picture?.file) continue;
      let url = picture.wechatUrl;
      if (!url) {
        const jpeg = await wechatIllustrationJpeg(key, e.key);
        if (!jpeg) continue;
        url = await uploadWechatArticleImage(jpeg, picture.file);
        await sql`UPDATE wechat_illustrations SET wechat_url = ${url} WHERE report_key = ${key} AND entry_key = ${e.key} AND file = ${picture.file}`;
      }
      images.set(e.key, url);
    }
    const article = found.render(images);
    if (Array.from(article.html).length > CONTENT_MAX) throw bad("正文太长，公众号不收；隐藏几条再推。");
    const draft: WechatDraftArticle = {
      title: article.title, author: SITE.name.slice(0, 16), digest: article.digest, content: article.html,
      content_source_url: article.readMoreUrl, thumb_media_id: coverId, need_open_comment: 1, only_fans_can_comment: 0,
      pic_crop_235_1: WECHAT_COVER_WIDE, pic_crop_1_1: WECHAT_COVER_SQUARE,
    };
    if (mediaId) action = (await updateWechatDraft(mediaId, draft)) ? "updated" : "recreated";
    if (action !== "updated") mediaId = await addWechatDraft(draft);
  } catch (error) {
    // The account's refusals are the editor's to fix (allowlist, permissions), shown as they are.
    if (error instanceof WechatApiError) throw new Conflict(error.message);
    throw error;
  }
  const push: Pushed = { draftMediaId: mediaId!, coverMediaId: coverId, coverEtag: etag, at: new Date().toISOString(), revision, by: actor, images: found.imagesEtag };
  await sql.begin(async (tx) => {
    await tx`
      INSERT INTO wechat_issues (report_key, push) VALUES (${key}, ${tx.json(push as never)})
      ON CONFLICT (report_key) DO UPDATE SET push = EXCLUDED.push`;
    await audit(actor, "wechat.push", `wechat:${key}`, null, row.push, push, { db: tx });
  });
  return { action, revision };
}
