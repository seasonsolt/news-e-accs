// The 视频号 (WeChat Channels) v2 edition of 「AI 早报」: a multi-beat vertical AI news daily show.
// Replaces the legacy single-prompt headline reader with a 3-stage editorial intelligence pipeline:
//   1. Rich candidate assembly (fixed printedIssue with wechat_topics & illustrations + 1,500c article
//      excerpts, story digests, structured facts/quotes, temporal hot_rankings velocity & participants,
//      X engagement surges, media assets, and editor voice examples).
//   2. Pass 1 Showrunner (archetype + smart curation assigning lead / co_lead / rapid_hit / egg / skip)
//      -> Pass 2 Director & Scriptwriter (v2 Storyboard with decoupled display/spoken narration, prosody,
//      visual templates, structured zero-image graphics, GPU media budget & SEO publishing package).
//   3. Deterministic layered grounding + 0-100 quality gate -> Conditional Pass 3 Surgical Repair ->
//      atomic DB persistence & multi-receipt completion.
//
// All model calls run strictly inside the pg-boss worker (`QUEUES.videoScript`) behind `MODEL_CALLS_ENABLED`
// and `paidRequest()` receipts/budgets. `videoSpec(key)` hydrates live story & media assets with zero LLM calls.
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { calendarDate, zonedDateTime } from "@aihot/contracts/time";
import {
  BGM_SECTIONS,
  DELIVERY_EMOTIONS,
  FALLBACK_GRAPHICS,
  isStoryboardV2,
  SFX_CUES,
  VISUAL_BEAT_TYPES,
  VISUAL_INTENT_KINDS,
  WECHAT_VIDEO_LIMITS,
  type CurationDecision,
  type DailyPlateSpec,
  type EpisodeArchetype,
  type StoryMediaAsset,
  type StoryRefAsset,
  type StoryRole,
  type StoryboardBeat,
  type VideoReadingTelemetry,
  type WechatVideoRenderSpec,
  type WechatVideoStoryboard,
} from "@aihot/contracts/wechat-video";
import { CATEGORIES } from "@aihot/industry/taxonomy";
import { EDITION_TIMES, EDITION_WHEN, SITE } from "@aihot/site";
import { config } from "../config.ts";
import { sql } from "../db.ts";
import { modelRoute } from "../editorial/models.ts";
import { promptText, promptVersion } from "../editorial/prompts.ts";
import { isRelease } from "../editorial/vocabulary.ts";
import type { HotEntry } from "../events/hot.ts";
import { sha256, stableJson } from "../lib/ids.ts";
import { logError } from "../lib/log-error.ts";
import { chatJson } from "../providers/llm.ts";
import { BudgetExceededError, completeReceipt, ReceiptBusyError, ReceiptUnknownError } from "../providers/receipts.ts";
import { shortQuote } from "../publication/detail.ts";
import { hotRankingAt, latestHotRanking } from "../publication/hot.ts";
import { storyTexts } from "../publication/story-text.ts";
import { DEFAULT_EDITORIAL_PALETTE, extractDailyPlatePalette } from "./daily-palette.ts";
import { letterReading } from "./reading.ts";
import { wechatColumn } from "./wechat-column.ts";
import { wechatComments } from "./wechat-comments.ts";
import { wechatIllustrations, type IllustrationRow } from "./wechat-illustrations.ts";
import { wechatTopics } from "./wechat-topics.ts";
import {
  applyFinalSafetyGuards,
  auditStoryboard,
  buildCandidateCorpus,
  buildPlatformPublishPack,
  extractFactCheckClaims,
  isBadNewsEntry,
  normalizePronunciation,
  type EvidenceCandidate,
} from "./wechat-video-audit.ts";
import { WECHAT_COLUMN, wechatArticle, type ColumnEntry, type WechatArticle, type WechatEdits } from "./wechat.ts";

/** Target maximum stories woven into one daily video (excluding skipped entries). */
export const VIDEO_ENTRIES = 6;
export const VIDEO_CAPTION_MAX = WECHAT_VIDEO_LIMITS.captionMax;
export const VIDEO_LINE_MAX = WECHAT_VIDEO_LIMITS.narrationMax;

const EXCERPT_MAX = 1500;
const VOICE_EXAMPLES = 10;
const HEADING_EXAMPLES = 8;
const VIDEO_EDIT_EXAMPLES = 5;
const COMMENTARY_CATEGORIES = new Set<string>(CATEGORIES.filter((c) => "commentary" in c).map((c) => c.key));

const PLAN_VERSION = promptVersion("wechat-video-plan");
const STORYBOARD_VERSION = promptVersion("wechat-video-storyboard");
const REPAIR_VERSION = promptVersion("wechat-video-repair");

// ── Stored DB Row & Legacy v1 Compatibility Shape ─────────────────────────────

interface LegacyV1Script {
  opening: string;
  segments: Array<{ key: string; narration: string; points?: string[] }>;
  egg?: { key: string; narration: string } | null;
  closing: string;
  caption: string;
}

export interface WechatVideoRow {
  status: "queued" | "writing" | "done" | "failed";
  request: string;
  script: WechatVideoStoryboard | null;
  error: string | null;
  requestedBy: string | null;
  editedBy: string | null;
  updatedAt: string;
}

// ── Zod Schemas for Multi-Pass LLM Outputs ────────────────────────────────────

const PlanSchema = z.object({
  archetype: z.enum(["headline_deep_dive", "thematic_clash", "big_release_special"]).catch("headline_deep_dive"),
  episodeThesis: z.string().trim().min(4).max(160),
  bgmProfile: z.object({
    genre: z.string().trim().min(1).max(60).catch("modern_tech_pulse"),
    bpm: z.number().int().min(80).max(150).catch(110),
    moodArc: z.string().trim().max(160).catch("urgent_hook -> focused_analysis -> brisk_hits -> warm_resolve"),
  }).catch({ genre: "modern_tech_pulse", bpm: 110, moodArc: "urgent_hook -> focused_analysis -> brisk_hits -> warm_resolve" }),
  assignments: z.array(z.object({
    n: z.number().int().min(1),
    role: z.enum(["lead", "co_lead", "rapid_hit", "egg", "skip"]),
    reason: z.string().trim().max(160).catch(""),
  })),
});

const PronunciationHintSchema = z.object({
  display: z.string().trim().min(1).max(80),
  spoken: z.string().trim().min(1).max(120),
});

const BeatDraftSchema = z.object({
  id: z.string().trim().min(1).max(40),
  section: z.enum(["hook", "lead", "co_lead", "rapid", "egg", "closing"]),
  type: z.enum(VISUAL_BEAT_TYPES),
  entryN: z.number().int().min(1).nullable().optional(),
  kicker: z.string().trim().min(1).max(20).catch("今日焦点"),
  roleLabel: z.string().trim().max(24).optional(),
  headline: z.string().trim().max(60).optional(),
  subline: z.string().trim().max(60).optional(),
  colorMood: z.enum(["brand_default", "heat_alert", "cool_analytical", "wry_contrast"]).catch("brand_default"),
  narrationDisplay: z.string().trim().min(1).max(400),
  narrationSpoken: z.string().trim().max(450).optional(),
  pronunciationHints: z.array(PronunciationHintSchema).max(16).catch([]),
  highlightKeywords: z.array(z.string().trim().min(1).max(30)).max(6).catch([]),
  delivery: z.object({
    emotion: z.enum(DELIVERY_EMOTIONS).catch("analytical"),
    pace: z.enum(["fast", "medium", "measured"]).catch("medium"),
    pauseBeforeMs: z.number().int().min(0).max(1500).catch(240),
    pauseAfterMs: z.number().int().min(0).max(1500).catch(280),
    instructOverride: z.string().trim().max(120).optional(),
  }).catch({ emotion: "analytical", pace: "medium", pauseBeforeMs: 240, pauseAfterMs: 280 }),
  sfxCue: z.enum(SFX_CUES).catch("whoosh"),
  bgmSection: z.enum(BGM_SECTIONS).catch("bed_analytical"),
  metric: z.object({
    value: z.string().trim().min(1).max(24),
    unit: z.string().trim().max(18).optional().catch(undefined),
    label: z.string().trim().min(1).max(36),
    delta: z.string().trim().max(24).optional().catch(undefined),
    sentiment: z.enum(["up", "alert", "neutral"]).optional().catch(undefined),
    series: z.array(z.number()).max(12).optional().catch(undefined),
  }).optional(),
  comparison: z.object({
    beforeLabel: z.string().trim().min(1).max(24),
    beforeText: z.string().trim().min(1).max(40),
    afterLabel: z.string().trim().min(1).max(24),
    afterText: z.string().trim().min(1).max(40),
    verdict: z.string().trim().max(32).optional(),
  }).optional(),
  quote: z.object({
    text: z.string().trim().min(1).max(80),
    attribution: z.string().trim().min(1).max(40),
    role: z.string().trim().max(32).optional(),
  }).optional(),
  bullets: z.array(z.string().trim().min(1).max(32)).max(WECHAT_VIDEO_LIMITS.maxBullets).optional(),
  entities: z.array(z.object({
    name: z.string().trim().min(1).max(32),
    role: z.string().trim().max(24).optional(),
    highlight: z.boolean().optional(),
  })).max(6).optional(),
  sourceEvidence: z.object({
    domain: z.string().trim().max(80).optional().catch(undefined),
    sourceName: z.string().trim().max(48).optional().catch(undefined),
    firstParty: z.boolean().optional().catch(undefined),
    otherSources: z.preprocess((v) => (Array.isArray(v) ? v.length : v), z.number().int().min(0)).optional().catch(undefined),
    highlightExcerpt: z.string().trim().max(80).optional().catch(undefined),
    focusBand: z.object({ yPct: z.number().min(0).max(100), hPct: z.number().min(1).max(100) }).optional().catch(undefined),
  }).optional(),
  cta: z.object({
    question: z.string().trim().min(2).max(60),
    options: z.tuple([z.string().trim().min(1).max(20), z.string().trim().min(1).max(20)]).optional(),
    siteLabel: z.string().trim().max(40).optional(),
    footerNote: z.string().trim().max(60).optional(),
  }).optional(),
  visualIntent: z.object({
    kind: z.enum(VISUAL_INTENT_KINDS).catch("procedural"),
    prompt: z.string().trim().max(600).optional(),
    motionPrompt: z.string().trim().max(300).optional(),
    fallbackGraphic: z.enum(FALLBACK_GRAPHICS).catch("stat_poster"),
    useSourceMedia: z.boolean().optional(),
  }).catch({ kind: "procedural", fallbackGraphic: "stat_poster" }),
});

const CoverDraftSchema = z.object({
  eyebrow: z.string().trim().min(1).max(24).catch("AI 早报"),
  hookHeadline: z.string().trim().min(2).max(40),
  headlineLines: z.tuple([z.string().trim().min(1).max(20), z.string().trim().min(1).max(20)]).optional(),
  highlightWord: z.string().trim().max(20).optional(),
  teaserStrip: z.string().trim().max(48).catch("深度拆解 + 高能快讯"),
  entryN: z.number().int().min(1).nullable().optional(),
  artPrompt: z.string().trim().max(600).optional(),
});

const PublishingDraftSchema = z.object({
  debateQuestion: z.string().trim().min(2).max(80),
  pinnedComment: z.string().trim().max(WECHAT_VIDEO_LIMITS.pinnedCommentMax).catch(""),
  hashtags: z.array(z.string().trim().min(1).max(32)).max(10).catch(["#AI早报", "#人工智能"]),
  caption: z.string().trim().max(WECHAT_VIDEO_LIMITS.captionMax).catch(""),
});

const StoryboardDraftSchema = z.object({
  cover: CoverDraftSchema,
  beats: z.array(BeatDraftSchema).min(2).max(WECHAT_VIDEO_LIMITS.maxBeats),
  publishing: PublishingDraftSchema,
});

const RepairDraftSchema = z.object({
  cover: CoverDraftSchema.optional(),
  beats: z.array(BeatDraftSchema).default([]),
  publishing: PublishingDraftSchema.optional(),
});

// ── Rich Candidate Enrichment ─────────────────────────────────────────────────

export interface EnrichedVideoCandidate extends EvidenceCandidate {
  entry: ColumnEntry;
  section: string;
  topicHeading: string | null;
  topicClusterSize: number;
  firstParty: boolean;
  score: number | null;
  reason: string | null;
  itemType: string | null;
  authorRole: string | null;
  sourceUrl: string | null;
  sourceIconUrl: string | null;
  hotRank: number | null;
  heat: number | null;
  trend: HotEntry["trend"] | null;
  trendPct: number | null;
  hotBadges: HotEntry["badges"];
  xEngagementRatio: number;
  hasIllustration: boolean;
  illustrationOrigin: IllustrationRow["origin"] | null;
  illustrationCredit: string | null;
  sourceMedia: StoryMediaAsset[];
  preScore: number;
}

const clip = (s: string, max: number): string => {
  const chars = Array.from(s.trim());
  return chars.length <= max ? chars.join("") : `${chars.slice(0, max - 1).join("")}…`;
};

const monthDay = (key: string) => {
  const [, m, d] = key.split("-").map(Number) as [number, number, number];
  return `${m} 月 ${d} 日`;
};

const hostOf = (url: string | null | undefined): string => {
  if (!url) return "";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};

function englishDensity(text: string): number {
  const total = Array.from(text.replace(/\s+/g, "")).length;
  if (!total) return 0;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  return latin / total;
}

function extractMediaAssets(row: {
  media: unknown;
  x_post: Record<string, unknown> | null;
  preview: { url?: string | null; width?: number; height?: number; shared?: boolean } | null;
}): StoryMediaAsset[] {
  const out: StoryMediaAsset[] = [];
  const seen = new Set<string>();
  const rawList: Array<Record<string, unknown>> = [
    ...((row.x_post?.media as Array<Record<string, unknown>> | undefined) ?? []),
    ...(((row.x_post?.quoted as Record<string, unknown> | undefined)?.media as Array<Record<string, unknown>> | undefined) ?? []),
    ...(Array.isArray(row.media) ? (row.media as Array<Record<string, unknown>>) : []),
  ];
  for (const m of rawList) {
    if (!m || typeof m !== "object") continue;
    const kind = m.kind === "video" ? "video" : m.kind === "image" ? "image" : null;
    const url = typeof m.url === "string" && /^https?:\/\//.test(m.url) ? m.url : null;
    if (!kind || !url || seen.has(url)) continue;
    const width = typeof m.width === "number" ? m.width : null;
    const height = typeof m.height === "number" ? m.height : null;
    if (kind === "image" && width !== null && width < 480) continue;
    seen.add(url);
    out.push({
      kind,
      url,
      poster: typeof m.poster === "string" ? m.poster : null,
      width,
      height,
      alt: typeof m.alt === "string" ? m.alt : null,
    });
    if (out.length >= 4) break;
  }
  if (out.length < 4 && row.preview?.url && !row.preview.shared && /^https?:\/\//.test(row.preview.url) && !seen.has(row.preview.url)) {
    out.push({
      kind: "image",
      url: row.preview.url,
      width: typeof row.preview.width === "number" ? row.preview.width : null,
      height: typeof row.preview.height === "number" ? row.preview.height : null,
    });
  }
  return out;
}

function computeVideoPriority(c: {
  score: number | null;
  heat: number | null;
  hotBadges: HotEntry["badges"];
  otherSources: number;
  firstParty: boolean;
  category: string | null;
  tags: string[];
  itemType: string | null;
  xEngagementRatio: number;
  followUpNote: string | null;
  topicClusterSize: number;
  title: string;
  body: string | null;
  hasMedia: boolean;
  added: boolean;
}): number {
  let s = c.score ?? 60;
  if (c.heat !== null) {
    s += Math.min(25, c.heat * 1.2 + (c.hotBadges.includes("surge") ? 8 : 0) + (c.hotBadges.includes("new") ? 5 : 0));
  }
  s += Math.min(12, Math.log2(1 + c.otherSources) * 5);
  if (c.firstParty) s += 6;
  if (isRelease(c.category, c.tags)) s += 10;
  if (c.xEngagementRatio > 1.5) s += Math.min(9, 3 * Math.log2(c.xEngagementRatio));
  if (c.followUpNote) s += 5;
  if (c.topicClusterSize >= 2) s += 4;
  if (/\d+(?:\.\d+)?\s*(?:%|亿|万|倍|[MBK]\b|GB|TB)/i.test(`${c.title} ${c.body ?? ""}`)) s += 4;
  if (c.hasMedia) s += 3;
  const commentary = COMMENTARY_CATEGORIES.has(c.category ?? "")
    || c.itemType === "opinion_analysis"
    || c.itemType === "tutorial_explainer";
  if (commentary) s -= 18;
  if (c.added) s -= 10;
  if (englishDensity(c.title) > 0.35) s -= 5;
  return Math.round(s * 10) / 10;
}

/**
 * The day's column as printed: now properly loads comments, topics (cluster headings & follow-up notes),
 * illustrations, and editor overrides so video curation sees the exact editorial state.
 */
export async function printedIssue(key: string): Promise<{
  article: WechatArticle;
  issueNumber: number;
  windowStart: string;
  windowEnd: string;
  illustrations: Map<string, IllustrationRow>;
} | null> {
  const column = await wechatColumn(key);
  if (column.status !== "ready") return null;
  const [comments, topics, illustrations, [row]] = await Promise.all([
    wechatComments(key),
    wechatTopics(key),
    wechatIllustrations(key),
    sql<{ edits: WechatEdits }[]>`SELECT edits FROM wechat_issues WHERE report_key = ${key}`,
  ]);
  const images = new Map(
    [...illustrations].flatMap(([entryKey, r]) =>
      r.file ? [[entryKey, { src: r.file, caption: r.credit ?? null }] as const] : [],
    ),
  );
  return {
    article: wechatArticle(column.report, column.extra, comments, row?.edits ?? {}, images, topics ?? undefined),
    issueNumber: column.report.issueNumber,
    windowStart: column.report.windowStart,
    windowEnd: column.report.windowEnd,
    illustrations,
  };
}

const printed = (article: WechatArticle) => article.entries.filter((e) => !e.hidden);

/** Batch-enriches every printed column entry with excerpts, digests, facts, hot signals, engagement and media. */
export async function assembleVideoCandidates(
  key: string,
  issue: NonNullable<Awaited<ReturnType<typeof printedIssue>>>,
): Promise<EnrichedVideoCandidate[]> {
  const entries = printed(issue.article);
  if (!entries.length) return [];

  const articleIds = entries.map((e) => e.key).filter((id) => !id.startsWith("title:"));
  const topicCounts = new Map<number, number>();
  for (const e of entries) if (e.topic !== null) topicCounts.set(e.topic, (topicCounts.get(e.topic) ?? 0) + 1);

  const windowEnd = new Date(issue.windowEnd);
  const windowStart = new Date(issue.windowStart);

  const [hotAtEnd, latestHot, itemRows, engageRows] = await Promise.all([
    hotRankingAt(windowEnd).catch(() => null),
    latestHotRanking().catch(() => null),
    articleIds.length
      ? sql<Array<{
          id: string;
          score: number | null;
          reason: string | null;
          category: string | null;
          tags: string[] | null;
          first_party: boolean;
          channel: string;
          url: string;
          original_title: string | null;
          story_id: string | null;
          excerpt: string | null;
          body_text: string | null;
          x_post: Record<string, unknown> | null;
          x_article: { title?: string; text?: string } | null;
          media: unknown;
          preview: { url?: string | null; width?: number; height?: number; shared?: boolean } | null;
          icon_url: string | null;
          author_role: string | null;
          item_type: string | null;
          zh_body: string | null;
          quoted_zh: string | null;
          fact_subject: string | null;
          fact_action: string | null;
          fact_object: string | null;
          fact_conditions: string | null;
          fact_evidence: string | null;
        }>>`
        SELECT DISTINCT ON (p.article_id)
          p.article_id AS id, p.score, p.reason, p.category, p.tags, p.first_party, p.channel, p.url,
          p.original_title, p.story_id::text AS story_id,
          a.excerpt, a.body_text, a.x_post, a.x_article - 'html' AS x_article, a.media, a.preview,
          s.icon_url,
          an.output->>'authorRole' AS author_role, an.output->>'itemType' AS item_type,
          tr.body_text AS zh_body, qt.text_zh AS quoted_zh,
          f.subject AS fact_subject, f.action AS fact_action, f.object AS fact_object, f.conditions AS fact_conditions,
          fa.evidence AS fact_evidence
        FROM publications p
        JOIN articles a ON a.id = p.article_id
        JOIN sources s ON s.id = p.source_id
        LEFT JOIN analyses an ON an.id = p.analysis_id
        LEFT JOIN translations tr ON tr.article_id = p.article_id AND tr.lang = 'zh' AND tr.revision >= a.revision
        LEFT JOIN quote_translations qt ON p.channel = 'x' AND qt.tweet_id = substring(a.x_post->'quoted'->>'url' from '/status/([0-9]+)')
        LEFT JOIN facts f ON f.id = p.fact_id
        LEFT JOIN fact_articles fa ON fa.fact_id = f.id AND fa.article_id = p.article_id
        WHERE p.article_id = ANY(${articleIds}::text[])
        ORDER BY p.article_id`
      : Promise.resolve([]),
    articleIds.length
      ? sql<Array<{ article_id: string; ratio: number }>>`
        WITH x AS (
          SELECT p.article_id, p.source_id, p.timeline_at, (a.raw->>'favorite')::float8 AS likes
          FROM publications p JOIN articles a ON a.id = p.article_id JOIN sources s ON s.id = p.source_id
          WHERE p.article_id = ANY(${articleIds}::text[]) AND s.kind = 'x_search' AND jsonb_typeof(a.raw->'favorite') = 'number'
            AND p.timeline_at >= ${windowStart} AND p.timeline_at <= ${windowEnd}
        )
        SELECT x.article_id, x.likes / b.usual AS ratio
        FROM x CROSS JOIN LATERAL (
          SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY (a.raw->>'favorite')::float8) AS usual, count(*) AS posts
          FROM publications p JOIN articles a ON a.id = p.article_id
          WHERE p.source_id = x.source_id AND NOT p.backfill AND jsonb_typeof(a.raw->'favorite') = 'number'
            AND p.timeline_at < x.timeline_at AND p.timeline_at >= x.timeline_at - interval '30 days'
        ) b
        WHERE b.posts >= 5 AND b.usual >= 20`.catch(() => [])
      : Promise.resolve([]),
  ]);

  const ranking = hotAtEnd?.entries.length ? hotAtEnd : latestHot;
  const hotByStory = new Map((ranking?.entries ?? []).map((e) => [Number(e.storyId), e]));
  const rowById = new Map(itemRows.map((r) => [r.id, r]));
  const ratioById = new Map(engageRows.map((r) => [r.article_id, Number(r.ratio) || 0]));

  const storyIds = [...new Set(itemRows.map((r) => (r.story_id ? Number(r.story_id) : null)).filter((n): n is number => n !== null && Number.isFinite(n)))];
  const digests = storyIds.length ? await storyTexts(storyIds).catch(() => new Map()) : new Map();

  return entries.map((e): EnrichedVideoCandidate => {
    const r = rowById.get(e.key);
    const storyId = r?.story_id ? Number(r.story_id) : null;
    const hot = storyId !== null ? hotByStory.get(storyId) ?? null : null;
    const storyText = storyId !== null ? digests.get(storyId) ?? null : null;
    const illus = issue.illustrations.get(e.key) ?? null;

    const xText = typeof r?.x_post?.text === "string" ? r.x_post.text : "";
    const quotedText = r?.quoted_zh || (typeof (r?.x_post?.quoted as Record<string, unknown> | undefined)?.text === "string"
      ? String((r!.x_post!.quoted as Record<string, unknown>).text)
      : "");
    const rawExcerpt = [
      r?.zh_body?.trim() || r?.x_article?.text?.trim() || r?.body_text?.trim() || xText.trim() || r?.excerpt?.trim() || "",
      quotedText.trim() ? `引用帖：${quotedText.trim()}` : "",
    ].filter(Boolean).join("\n");
    const excerpt = rawExcerpt ? clip(rawExcerpt.replace(/\s+/g, " "), EXCERPT_MAX) : null;

    const factParts = [r?.fact_subject, r?.fact_action, r?.fact_object, r?.fact_conditions].filter(Boolean);
    const factSummary = factParts.length ? factParts.join(" · ") : null;
    const evidenceQuote = shortQuote(r?.fact_evidence);
    const sourceMedia = r ? extractMediaAssets(r) : [];
    const xAvatar = typeof r?.x_post?.avatarUrl === "string" ? r.x_post.avatarUrl : null;
    const hasIllustration = !!illus?.file;
    const score = r?.score === null || r?.score === undefined ? null : Number(r.score);
    const otherSources = Math.max(e.otherSources ?? 0, hot ? Math.max(0, hot.sourceCount - 1) : 0);
    const firstParty = e.firstParty || Boolean(r?.first_party);
    const tags = r?.tags ?? [];
    const category = r?.category ?? null;
    const xEngagementRatio = ratioById.get(e.key) ?? 0;
    const topicHeading = e.topic !== null ? issue.article.topics[e.topic]?.title ?? null : null;
    const topicClusterSize = e.topic !== null ? topicCounts.get(e.topic) ?? 1 : 1;
    const badNews = isBadNewsEntry({ title: e.title, body: e.body, excerpt, tags });

    return {
      key: e.key,
      entry: e,
      section: e.section,
      title: e.title,
      originalTitle: r?.original_title ?? null,
      body: e.body,
      comment: e.comment,
      followUpNote: e.followUpNote,
      related: e.related,
      sourceName: e.sourceName,
      excerpt,
      storyDigest: storyText?.digest ?? storyText?.summary ?? null,
      factSummary,
      evidenceQuote,
      hotSourceNames: hot?.sourceNames ?? [],
      otherSources,
      hotParticipantCount: hot?.participantCount ?? null,
      category,
      tags,
      badNews,
      topicHeading,
      topicClusterSize,
      firstParty,
      score,
      reason: r?.reason ?? null,
      itemType: r?.item_type ?? null,
      authorRole: r?.author_role ?? null,
      sourceUrl: r?.url ?? null,
      sourceIconUrl: r?.icon_url ?? xAvatar,
      hotRank: hot?.rank ?? null,
      heat: hot?.heat ?? null,
      trend: hot?.trend ?? null,
      trendPct: hot?.trendPct ?? null,
      hotBadges: hot?.badges ?? [],
      xEngagementRatio,
      hasIllustration,
      illustrationOrigin: illus?.file ? illus.origin : null,
      illustrationCredit: illus?.file ? illus.credit : null,
      sourceMedia,
      preScore: computeVideoPriority({
        score,
        heat: hot?.heat ?? null,
        hotBadges: hot?.badges ?? [],
        otherSources,
        firstParty,
        category,
        tags,
        itemType: r?.item_type ?? null,
        xEngagementRatio,
        followUpNote: e.followUpNote,
        topicClusterSize,
        title: e.title,
        body: e.body,
        hasMedia: hasIllustration || sourceMedia.length > 0,
        added: e.added,
      }),
    };
  });
}

// ── Editor Voice Few-Shot Learning Queries ────────────────────────────────────

async function editorComments(): Promise<string> {
  const rows = await sql<{ title: string; comment: string }[]>`
    SELECT coalesce(nullif(btrim(e.value->>'title'), ''), p.title) AS title, btrim(e.value->>'comment') AS comment
    FROM wechat_issues i CROSS JOIN LATERAL jsonb_each(coalesce(i.edits->'entries', '{}'::jsonb)) e
    LEFT JOIN publications p ON p.article_id = e.key
    LEFT JOIN wechat_comments c ON c.report_key = i.report_key AND c.item_id = e.key
    WHERE nullif(btrim(e.value->>'comment'), '') IS NOT NULL AND btrim(e.value->>'comment') IS DISTINCT FROM c.comment
      AND coalesce(nullif(btrim(e.value->>'title'), ''), p.title) IS NOT NULL
    ORDER BY i.report_key DESC, e.key LIMIT ${VOICE_EXAMPLES}`.catch(() => []);
  return rows.length ? rows.map((r) => `- 「${r.title}」\n  点评：${r.comment}`).join("\n") : "（还没有）";
}

async function editorHeadings(): Promise<string> {
  const rows = await sql<{ generated: string; title: string }[]>`
    SELECT t.topics -> (k.key::int) ->> 'title' AS generated, btrim(k.value) AS title
    FROM wechat_issues i JOIN wechat_topics t ON t.report_key = i.report_key
    CROSS JOIN LATERAL jsonb_each_text(coalesce(i.edits->'topicTitles', '{}'::jsonb)) k
    WHERE k.key ~ '^[0-9]+$' AND nullif(btrim(k.value), '') IS NOT NULL
      AND btrim(k.value) IS DISTINCT FROM t.topics -> (k.key::int) ->> 'title'
    ORDER BY i.report_key DESC, k.key LIMIT ${HEADING_EXAMPLES}`.catch(() => []);
  return rows.length ? rows.map((r) => `- ${r.generated ?? "（无）"} → ${r.title}`).join("\n") : "（还没有）";
}

async function editorVideoSamples(): Promise<string> {
  const rows = await sql<{ report_key: string; script: unknown }[]>`
    SELECT report_key, script FROM wechat_videos
    WHERE edited_by IS NOT NULL AND script IS NOT NULL
    ORDER BY updated_at DESC LIMIT ${VIDEO_EDIT_EXAMPLES}`.catch(() => []);
  const lines: string[] = [];
  for (const r of rows) {
    if (isStoryboardV2(r.script)) {
      const hook = r.script.beats.find((b) => b.section === "hook")?.narrationDisplay;
      const lead = r.script.beats.find((b) => b.section === "lead")?.narrationDisplay;
      const rapid = r.script.beats.find((b) => b.section === "rapid")?.narrationDisplay;
      const sample = [hook && `开场：${hook}`, lead && `重点：${lead}`, rapid && `快讯：${rapid}`].filter(Boolean).join(" / ");
      if (sample) lines.push(`- ${r.report_key}：${sample}`);
    } else if (r.script && typeof r.script === "object") {
      const legacy = r.script as Partial<LegacyV1Script>;
      const first = legacy.segments?.[0]?.narration;
      if (first) lines.push(`- ${r.report_key}：${clip(first, 120)}`);
    }
  }
  return lines.length ? lines.join("\n") : "（还没有）";
}

// ── Public Helpers ────────────────────────────────────────────────────────────

export async function wechatVideo(key: string): Promise<WechatVideoRow | null> {
  const [row] = await sql<Array<Omit<WechatVideoRow, "script"> & { script: unknown }>>`
    SELECT status, request, script, error, requested_by AS "requestedBy", edited_by AS "editedBy", updated_at AS "updatedAt"
    FROM wechat_videos WHERE report_key = ${key}`;
  if (!row) return null;
  if (!row.script) return { ...row, script: null };
  return { ...row, script: isStoryboardV2(row.script) ? row.script : upgradeLegacyScript(key, row.script as LegacyV1Script) };
}

export function scriptingUnavailable(): string | null {
  return config.modelCallsEnabled ? null : "模型调用没有打开（MODEL_CALLS_ENABLED），不能生成口播稿。";
}

function failure(error: unknown): string {
  if (error instanceof BudgetExceededError) return "模型预算用完了，稍后再试，或在后台「设置 → 预算」里调高。";
  if (error instanceof ReceiptBusyError) return "同一份分镜脚本正在写，等它写完。";
  if (error instanceof ReceiptUnknownError) return "写稿中断了（超时或 worker 重启），可以重新生成。";
  return String(error instanceof Error ? error.message : error).slice(0, 600);
}

/** Graceful on-the-fly adapter if a historical pre-v2 row still exists in `wechat_videos`. */
export function upgradeLegacyScript(date: string, legacy: LegacyV1Script): WechatVideoStoryboard {
  const [lead, ...briefs] = legacy.segments ?? [];
  const beats: StoryboardBeat[] = [];
  const mk = (
    id: string,
    section: StoryboardBeat["section"],
    type: StoryboardBeat["type"],
    entryKey: string | null,
    kicker: string,
    display: string,
    emotion: StoryboardBeat["delivery"]["emotion"],
    sfxCue: StoryboardBeat["sfxCue"],
    bgmSection: StoryboardBeat["bgmSection"],
    extra: Partial<StoryboardBeat> = {},
  ): StoryboardBeat => {
    const clean = display.trim() || " ";
    const { narrationSpoken, pronunciationHints } = normalizePronunciation(clean);
    return {
      id,
      section,
      type,
      entryKey,
      kicker,
      colorMood: section === "egg" ? "wry_contrast" : "brand_default",
      narrationDisplay: clean,
      narrationSpoken,
      pronunciationHints,
      highlightKeywords: [],
      delivery: { emotion, pace: section === "rapid" ? "fast" : "medium", pauseBeforeMs: 220, pauseAfterMs: 260 },
      sfxCue,
      bgmSection,
      visualIntent: { kind: "procedural", fallbackGraphic: "stat_poster" },
      ...extra,
    };
  };

  if (legacy.opening?.trim()) {
    beats.push(mk("hook", "hook", "cold_open_hook", lead?.key ?? null, "今日焦点", legacy.opening, "hook_punch", "impact", "intro_sting"));
  }
  if (lead) {
    beats.push(mk("lead-1", "lead", "hero_visual", lead.key, "今日重点", lead.narration, "authoritative", "whoosh", "bed_analytical", {
      roleLabel: "头条",
      bullets: lead.points?.slice(0, 3),
    }));
  }
  briefs.forEach((b, idx) => {
    beats.push(mk(`rapid-${idx + 1}`, "rapid", "rapid_card", b.key, `快讯 ${idx + 1}`, b.narration, "urgent_brisk", "rapid_tick", "bed_driving", {
      roleLabel: `快讯 · ${String(idx + 1).padStart(2, "0")}/${String(briefs.length).padStart(2, "0")}`,
    }));
  });
  if (legacy.egg?.narration) {
    beats.push(mk("egg-1", "egg", "egg_punchline", legacy.egg.key, "彩蛋", legacy.egg.narration, "deadpan_wry", "egg_stamp", "drop_comedy", { roleLabel: "彩蛋" }));
  }
  beats.push(mk("cta", "closing", "closing_cta", lead?.key ?? null, "今日一问", legacy.closing || "完整早报在 e-acc.ai，明天见。", "warm_cta", "closing_chime", "outro_swell", {
    cta: {
      question: "今天哪条 AI 动态最影响你？",
      siteLabel: new URL(SITE.defaultUrl).host,
      footerNote: `${WECHAT_COLUMN}${EDITION_WHEN.daily} 更新`,
    },
  }));

  const totalChars = beats.reduce((n, b) => n + Array.from(b.narrationDisplay).length, 0);
  const est = Math.max(15, Math.round(totalChars / WECHAT_VIDEO_LIMITS.spokenCharsPerSecond));
  return {
    schemaVersion: 2,
    visualStyle: "editorial_plate",
    archetype: "headline_deep_dive",
    episodeThesis: `${monthDay(date)} AI 早报（由旧版口播稿转换）`,
    targetDurationSec: est,
    bgmProfile: { genre: "modern_tech_pulse", bpm: 108, moodArc: "steady_briefing" },
    cover: {
      eyebrow: `${WECHAT_COLUMN} · ${date.slice(5).replace("-", ".")}`,
      hookHeadline: clip(lead?.points?.[0] || lead?.narration || `${WECHAT_COLUMN} ${monthDay(date)}`, 16),
      teaserStrip: briefs.length ? `1 重点 + ${briefs.length} 条快讯` : "今日重点拆解",
      entryKey: lead?.key ?? null,
    },
    beats,
    publishing: {
      debateQuestion: "今天哪条 AI 动态最影响你？",
      pinnedComment: `完整早报请访问 ${new URL(SITE.defaultUrl).host}`,
      hashtags: ["#AI早报", "#人工智能", "#AI"],
      caption: legacy.caption || `${WECHAT_COLUMN}｜${monthDay(date)}`,
    },
    meta: {
      curationDecisions: [],
      qualityReport: {
        overallScore: 60,
        dimensions: { hookStrength: 10, insightDensity: 15, audioNaturalness: 12, visualVariety: 8, factGrounding: 15 },
        hardViolations: [],
        warnings: ["此期脚本为旧版口播稿自动适配，建议点「重新生成」升级为 SOTA v2 分镜脚本。"],
        repairedBeats: [],
        estimatedDurationSec: est,
      },
      promptVersions: { plan: "legacy-v1", storyboard: "legacy-v1" },
      receiptIds: [],
    },
  };
}

// ── Prompt Builders & Normalization Helpers ───────────────────────────────────

function formatPlanBrief(c: EnrichedVideoCandidate, n: number): string {
  const meta = [
    `预评分=${c.preScore}`,
    `栏目=${c.section}`,
    c.category ? `分类=${c.category}` : "",
    c.itemType ? `形态=${c.itemType}` : "",
    c.firstParty ? "一手官方" : "",
    c.hotRank !== null ? `热榜#${c.hotRank}(热度${c.heat}${c.hotBadges.length ? "," + c.hotBadges.join("/") : ""})` : "",
    c.otherSources ? `另有${c.otherSources}家信源` : "",
    c.xEngagementRatio >= 2 ? `X互动飙升${c.xEngagementRatio.toFixed(1)}倍` : "",
    c.topicHeading ? `主题组「${c.topicHeading}」` : "",
    c.hasIllustration || c.sourceMedia.length ? "有可用图素材" : "无现成图",
    c.entry.added ? "补充凑数条目" : "",
    c.badNews ? "【坏消息/禁彩蛋】" : "",
  ].filter(Boolean).join(" | ");
  return [
    `${n}. ${c.title}`,
    `   [${meta}]`,
    c.followUpNote ? `   跟进新变化：${c.followUpNote}` : "",
    c.body ? `   摘要：${clip(c.body, 220)}` : "",
    c.reason ? `   推荐理由：${clip(c.reason, 140)}` : "",
    c.comment ? `   主编点评：${c.comment}` : "",
  ].filter(Boolean).join("\n");
}

function formatStoryboardDossier(c: EnrichedVideoCandidate, n: number, role: StoryRole, reason: string): string {
  const roleLabel = { lead: "头号重点 (lead)", co_lead: "碰撞副头条 (co_lead)", rapid_hit: "快讯 (rapid_hit)", egg: "彩蛋 (egg)" }[role];
  const mediaNote = [
    c.hasIllustration ? `已有配图(来源:${c.illustrationOrigin ?? "unknown"})` : "",
    c.sourceMedia.length ? `原文媒体 ${c.sourceMedia.length} 个(${c.sourceMedia.some((m) => m.kind === "video") ? "含视频" : "图片"})` : "",
  ].filter(Boolean).join("；") || "无现成图片（请用 procedural 信息图形或分配有限的 GPU 配图）";
  return [
    `=== 条目 ${n} ｜ 角色：${roleLabel} ｜ 入选理由：${reason || "核心动态"} ===`,
    `标题：${c.title}`,
    c.originalTitle && c.originalTitle !== c.title ? `原标题：${c.originalTitle}` : "",
    `来源：${c.sourceName}${c.firstParty ? "（一手官方）" : ""}${c.otherSources ? ` · 另有 ${c.otherSources} 家信源报道` : ""}${c.hotRank ? ` · 热榜 #${c.hotRank}（热度 ${c.heat}）` : ""}`,
    c.topicHeading ? `所属主题判断：${c.topicHeading}` : "",
    c.followUpNote ? `跟进进展：${c.followUpNote}` : "",
    c.body ? `早报摘要：${c.body}` : "",
    c.reason ? `推荐理由：${c.reason}` : "",
    c.comment ? `主编点评：${c.comment}` : "",
    c.storyDigest ? `多源事件综述：${clip(c.storyDigest, 500)}` : "",
    c.factSummary ? `结构化事实：${c.factSummary}` : "",
    c.evidenceQuote ? `原文关键句：${c.evidenceQuote}` : "",
    c.related?.length ? `同事件其他角度：${c.related.slice(0, 3).join("；")}` : "",
    c.excerpt ? `原文节选：${c.excerpt}` : "",
    `可用素材：${mediaNote}`,
    c.badNews ? "【安全提醒】此条涉及坏消息/安全/诉讼/裁员/伤害，必须采用 sober_factual 克制平实语气，严禁调侃！" : "",
  ].filter(Boolean).join("\n");
}

function normalizePlan(
  raw: z.infer<typeof PlanSchema>,
  candidates: EnrichedVideoCandidate[],
): {
  archetype: EpisodeArchetype;
  episodeThesis: string;
  bgmProfile: WechatVideoStoryboard["bgmProfile"];
  selected: Array<{ candidate: EnrichedVideoCandidate; role: StoryRole; reason: string }>;
  decisions: CurationDecision[];
} {
  const byN = new Map(candidates.map((c, idx) => [idx + 1, c]));
  const assigned = new Map<string, { role: StoryRole | "skip"; reason: string }>();
  for (const a of raw.assignments) {
    const c = byN.get(a.n);
    if (!c || assigned.has(c.key)) continue;
    // Hard safety guard: never assign bad-news entry to egg
    const role = a.role === "egg" && c.badNews ? "skip" : a.role;
    assigned.set(c.key, { role, reason: a.reason });
  }
  for (const c of candidates) {
    if (!assigned.has(c.key)) assigned.set(c.key, { role: "skip", reason: "未入选本期视频" });
  }

  let lead = candidates.find((c) => assigned.get(c.key)?.role === "lead") ?? null;
  if (!lead) {
    lead = [...candidates].sort((a, b) => b.preScore - a.preScore)[0]!;
    assigned.set(lead.key, { role: "lead", reason: "综合热度与新闻价值最高" });
  }

  let coLead = raw.archetype === "thematic_clash"
    ? candidates.find((c) => c.key !== lead!.key && assigned.get(c.key)?.role === "co_lead") ?? null
    : null;
  const archetype: EpisodeArchetype = raw.archetype === "thematic_clash" && !coLead ? "headline_deep_dive" : raw.archetype;

  const rapidHits = candidates
    .filter((c) => c.key !== lead!.key && c.key !== coLead?.key && assigned.get(c.key)?.role === "rapid_hit")
    .slice(0, coLead ? 3 : 4);

  // If the model under-selected rapid hits when plenty of candidates exist, promote top non-commentary ones
  const minRapids = Math.min(2, Math.max(0, candidates.length - (coLead ? 2 : 1)));
  if (rapidHits.length < minRapids) {
    const used = new Set([lead.key, ...(coLead ? [coLead.key] : []), ...rapidHits.map((r) => r.key)]);
    const extras = candidates
      .filter((c) => !used.has(c.key) && assigned.get(c.key)?.role !== "egg")
      .sort((a, b) => b.preScore - a.preScore)
      .slice(0, minRapids - rapidHits.length);
    for (const ex of extras) {
      rapidHits.push(ex);
      assigned.set(ex.key, { role: "rapid_hit", reason: "高优先级补位快讯" });
    }
  }

  const chosenMain = new Set([lead.key, ...(coLead ? [coLead.key] : []), ...rapidHits.map((r) => r.key)]);
  const egg = candidates.find((c) => !chosenMain.has(c.key) && !c.badNews && assigned.get(c.key)?.role === "egg") ?? null;

  const selected: Array<{ candidate: EnrichedVideoCandidate; role: StoryRole; reason: string }> = [
    { candidate: lead, role: "lead", reason: assigned.get(lead.key)?.reason ?? "" },
    ...(coLead ? [{ candidate: coLead, role: "co_lead" as const, reason: assigned.get(coLead.key)?.reason ?? "" }] : []),
    ...rapidHits.map((c) => ({ candidate: c, role: "rapid_hit" as const, reason: assigned.get(c.key)?.reason ?? "" })),
    ...(egg ? [{ candidate: egg, role: "egg" as const, reason: assigned.get(egg.key)?.reason ?? "" }] : []),
  ];

  const finalRoles = new Map(selected.map((s) => [s.candidate.key, s.role]));
  const decisions: CurationDecision[] = candidates.map((c) => ({
    entryKey: c.key,
    title: c.title,
    role: finalRoles.get(c.key) ?? "skip",
    preScore: c.preScore,
    reason: assigned.get(c.key)?.reason || (finalRoles.has(c.key) ? "入选本期" : "未入选"),
  }));

  return { archetype, episodeThesis: raw.episodeThesis, bgmProfile: raw.bgmProfile, selected, decisions };
}

function hydrateDraftBeat(
  raw: z.infer<typeof BeatDraftSchema>,
  selectedByN: ReadonlyMap<number, EnrichedVideoCandidate>,
  leadKey: string,
  siteHost: string,
): StoryboardBeat {
  const cand = raw.entryN ? selectedByN.get(raw.entryN) ?? null : null;
  const entryKey = cand?.key ?? (raw.section === "hook" || raw.section === "closing" ? leadKey : null);
  const { narrationSpoken, pronunciationHints } = normalizePronunciation(
    raw.narrationDisplay,
    raw.narrationSpoken,
    raw.pronunciationHints,
  );

  let sourceAssetRef: StoryboardBeat["visualIntent"]["sourceAssetRef"];
  if ((raw.visualIntent.kind === "source_screenshot" || raw.visualIntent.useSourceMedia) && cand) {
    if (cand.hasIllustration) {
      sourceAssetRef = { kind: "illustration", ref: cand.key, credit: cand.illustrationCredit };
    } else if (cand.sourceMedia[0]) {
      const m = cand.sourceMedia[0];
      sourceAssetRef = { kind: m.kind === "video" ? "article_video" : "article_media", ref: m.poster ?? m.url, credit: cand.sourceUrl };
    }
  }

  const visualKind = raw.visualIntent.kind === "source_screenshot" && !sourceAssetRef ? "procedural" : raw.visualIntent.kind;
  const sourceEvidence = raw.sourceEvidence
    ? {
        domain: raw.sourceEvidence.domain || hostOf(cand?.sourceUrl) || cand?.sourceName || siteHost,
        sourceName: raw.sourceEvidence.sourceName || cand?.sourceName || SITE.name,
        firstParty: raw.sourceEvidence.firstParty ?? cand?.firstParty ?? false,
        ...(raw.sourceEvidence.otherSources !== undefined ? { otherSources: raw.sourceEvidence.otherSources } : cand?.otherSources ? { otherSources: cand.otherSources } : {}),
        ...(raw.sourceEvidence.highlightExcerpt ? { highlightExcerpt: raw.sourceEvidence.highlightExcerpt } : {}),
        ...(raw.sourceEvidence.focusBand ? { focusBand: raw.sourceEvidence.focusBand } : {}),
      }
    : undefined;

  const cta = raw.cta
    ? {
        question: raw.cta.question,
        ...(raw.cta.options ? { options: raw.cta.options } : {}),
        siteLabel: raw.cta.siteLabel || siteHost,
        footerNote: raw.cta.footerNote || `${WECHAT_COLUMN}${EDITION_WHEN.daily} 更新 · 完整原文见置顶评论`,
      }
    : undefined;

  return {
    id: raw.id,
    section: raw.section,
    type: raw.type,
    entryKey,
    kicker: raw.kicker,
    ...(raw.roleLabel ? { roleLabel: raw.roleLabel } : {}),
    ...(raw.headline ? { headline: raw.headline } : {}),
    ...(raw.subline ? { subline: raw.subline } : {}),
    colorMood: raw.colorMood,
    narrationDisplay: raw.narrationDisplay,
    narrationSpoken,
    pronunciationHints,
    highlightKeywords: raw.highlightKeywords,
    delivery: raw.delivery,
    sfxCue: raw.sfxCue,
    bgmSection: raw.bgmSection,
    ...(raw.metric ? { metric: raw.metric } : {}),
    ...(raw.comparison ? { comparison: raw.comparison } : {}),
    ...(raw.quote ? { quote: raw.quote } : {}),
    ...(raw.bullets?.length ? { bullets: raw.bullets } : {}),
    ...(raw.entities?.length ? { entities: raw.entities } : {}),
    ...(sourceEvidence ? { sourceEvidence } : {}),
    ...(cta ? { cta } : {}),
    visualIntent: {
      kind: visualKind,
      ...(raw.visualIntent.prompt ? { prompt: raw.visualIntent.prompt } : {}),
      ...(raw.visualIntent.motionPrompt ? { motionPrompt: raw.visualIntent.motionPrompt } : {}),
      fallbackGraphic: raw.visualIntent.fallbackGraphic,
      ...(sourceAssetRef ? { sourceAssetRef } : {}),
    },
  };
}

function normalizeHashtags(tags: string[]): string[] {
  const out: string[] = [];
  const add = (t: string) => {
    const clean = "#" + t.trim().replace(/^#+/, "").replace(/\s+/g, "");
    if (clean.length > 1 && !out.includes(clean)) out.push(clean);
  };
  add("AI早报");
  add("人工智能");
  for (const t of tags) add(t);
  return out.slice(0, 7);
}

function defaultCaption(
  date: string,
  issueNumber: number,
  debateQuestion: string,
  selected: Array<{ candidate: EnrichedVideoCandidate; role: StoryRole }>,
  hashtags: string[],
  siteHost: string,
): string {
  const bullets = selected.map((s) => `· ${s.candidate.title}`);
  return clip(
    [
      debateQuestion,
      "",
      `本期「${SITE.name} ${WECHAT_COLUMN} · ${date.slice(5).replace("-", ".")} 第 ${issueNumber} 期」：`,
      ...bullets,
      "",
      `完整早报与原文出处见置顶评论 / 公众号「${SITE.name}」 / ${siteHost}`,
      "",
      hashtags.join(" "),
    ].join("\n"),
    VIDEO_CAPTION_MAX,
  );
}

// ── Main 3-Stage Worker Job ───────────────────────────────────────────────────

/** The worker's job: runs Pass 1 Plan -> Pass 2 Storyboard -> Audit -> Optional Pass 3 Repair. */
export async function writeWechatVideoScript(job: { date: string; request: string }): Promise<{ status: string }> {
  const mine = sql`report_key = ${job.date} AND request = ${job.request}`;
  const unavailable = scriptingUnavailable();
  if (unavailable) {
    await sql`UPDATE wechat_videos SET status = 'failed', error = ${unavailable}, updated_at = now() WHERE ${mine} AND status IN ('queued', 'writing')`;
    return { status: "disabled" };
  }
  const claimed = await sql`UPDATE wechat_videos SET status = 'writing', updated_at = now() WHERE ${mine} AND status IN ('queued', 'writing') RETURNING 1`;
  if (!claimed.length) return { status: "superseded" };

  const receiptIds: number[] = [];
  try {
    const issue = await printedIssue(job.date);
    const candidates = issue ? await assembleVideoCandidates(job.date, issue) : [];
    if (!issue || !candidates.length) throw new Error("这一天没有可以做视频的早报。");

    const siteHost = new URL(issue.article.readMoreUrl).host;
    const route = await modelRoute("wechatVideo");
    const [headingsExamples, commentExamples, videoExamples] = await Promise.all([
      editorHeadings(),
      editorComments(),
      editorVideoSamples(),
    ]);

    const slateForPlan = candidates.slice(0, 15);
    const topicsSummary = issue.article.topics.length
      ? `今日公众号主题分组：\n${issue.article.topics.map((t, i) => `- 主题 ${i + 1}：${t.title}`).join("\n")}\n\n`
      : "";

    // ── Pass 1: Showrunner & Curation Plan ──
    const planRes = await chatJson({
      ...route,
      purpose: "wechat_video_plan",
      promptVersion: PLAN_VERSION,
      attemptTag: job.request,
      subject: `wechat-video-plan:${job.date}@${sha256(stableJson(slateForPlan.map((c) => [c.key, c.title, c.preScore, c.topicHeading, c.comment])))}`,
      system: promptText("wechat-video-plan", { editorHeadings: headingsExamples }),
      user: [
        `日期：${job.date}（${monthDay(job.date)}，第 ${issue.issueNumber} 期）`,
        `${topicsSummary}今日全部候选条目（共 ${slateForPlan.length} 条）：`,
        "",
        slateForPlan.map((c, k) => formatPlanBrief(c, k + 1)).join("\n\n"),
      ].join("\n"),
      schema: PlanSchema,
      temperature: 0.4,
      maxTokens: 1600,
    });
    receiptIds.push(planRes.receiptId);

    const plan = normalizePlan(planRes.data, slateForPlan);
    const selectedByN = new Map(plan.selected.map((s, idx) => [idx + 1, s.candidate]));
    const selectedByKey = new Map(plan.selected.map((s) => [s.candidate.key, s.candidate]));
    const leadKey = plan.selected[0]!.candidate.key;

    // ── Pass 2: Director & Storyboard Scriptwriter ──
    const boardRes = await chatJson({
      ...route,
      purpose: "wechat_video_storyboard",
      promptVersion: STORYBOARD_VERSION,
      attemptTag: job.request,
      subject: `wechat-video-board:${job.date}@${sha256(stableJson({ archetype: plan.archetype, thesis: plan.episodeThesis, entries: plan.selected.map((s) => [s.candidate.key, s.role, s.candidate.title, s.candidate.comment]) }))}`,
      system: promptText("wechat-video-storyboard", {
        editorComments: commentExamples,
        editorVideoSamples: videoExamples,
      }),
      user: [
        `日期：${job.date}（${monthDay(job.date)}，第 ${issue.issueNumber} 期）｜站点：${siteHost}`,
        `节目结构：${plan.archetype}`,
        `本期核心主线：${plan.episodeThesis}`,
        `配乐气质：${plan.bgmProfile.genre} (${plan.bgmProfile.bpm} BPM, ${plan.bgmProfile.moodArc})`,
        "",
        `入选条目完整资料（共 ${plan.selected.length} 条，严格只写这些条目并依据下方证据）：`,
        "",
        plan.selected.map((s, k) => formatStoryboardDossier(s.candidate, k + 1, s.role, s.reason)).join("\n\n"),
      ].join("\n"),
      schema: StoryboardDraftSchema,
      temperature: 0.65,
      maxTokens: 6000,
    });
    receiptIds.push(boardRes.receiptId);
    let model = boardRes.model;

    const hashtags = normalizeHashtags(boardRes.data.publishing.hashtags);
    const debateQuestion = boardRes.data.publishing.debateQuestion;
    const draftCoverEntry = boardRes.data.cover.entryN ? selectedByN.get(boardRes.data.cover.entryN)?.key ?? leadKey : leadKey;

    let storyboard: WechatVideoStoryboard = {
      schemaVersion: 2,
      visualStyle: "editorial_plate",
      archetype: plan.archetype,
      episodeThesis: plan.episodeThesis,
      targetDurationSec: 80,
      bgmProfile: plan.bgmProfile,
      cover: {
        eyebrow: boardRes.data.cover.eyebrow,
        hookHeadline: boardRes.data.cover.hookHeadline,
        ...(boardRes.data.cover.headlineLines ? { headlineLines: boardRes.data.cover.headlineLines } : {}),
        ...(boardRes.data.cover.highlightWord ? { highlightWord: boardRes.data.cover.highlightWord } : {}),
        teaserStrip: boardRes.data.cover.teaserStrip,
        entryKey: draftCoverEntry,
        ...(boardRes.data.cover.artPrompt ? { artPrompt: boardRes.data.cover.artPrompt } : {}),
      },
      beats: boardRes.data.beats.map((b) => hydrateDraftBeat(b, selectedByN, leadKey, siteHost)),
      publishing: {
        debateQuestion,
        pinnedComment: clip(
          boardRes.data.publishing.pinnedComment || `${debateQuestion}\n\n完整早报与原文出处，微信搜公众号「${SITE.name}」或访问 ${siteHost}。`,
          WECHAT_VIDEO_LIMITS.pinnedCommentMax,
        ),
        hashtags,
        caption: clip(
          boardRes.data.publishing.caption || defaultCaption(job.date, issue.issueNumber, debateQuestion, plan.selected, hashtags, siteHost),
          VIDEO_CAPTION_MAX,
        ),
      },
      meta: {
        curationDecisions: plan.decisions,
        qualityReport: {
          overallScore: 0,
          dimensions: { hookStrength: 0, insightDensity: 0, audioNaturalness: 0, visualVariety: 0, factGrounding: 0 },
          hardViolations: [],
          warnings: [],
          repairedBeats: [],
          estimatedDurationSec: 80,
        },
        promptVersions: { plan: PLAN_VERSION, storyboard: STORYBOARD_VERSION },
        receiptIds: [...receiptIds],
      },
    };

    // ── Deterministic Grounding + Quality Audit ──
    const episodeMeta = { date: job.date, issueNumber: issue.issueNumber, site: siteHost };
    let audit = auditStoryboard(storyboard, selectedByKey, episodeMeta);
    let repairedBeats: string[] = [];
    let usedRepair = false;

    // Give weak openings and generic questions one rewrite even on a high-scoring board.
    const repairIssues = audit.violations.filter((v) =>
      v.hard || audit.report.overallScore < 72 || v.kind === "hook_weak" || v.field === "publishing.debateQuestion",
    );
    if (repairIssues.length || audit.report.overallScore < 72) {
      const failingBeatIds = new Set(
        repairIssues
          .map((v) => v.beatId)
          .filter((id) => id !== "cover" && id !== "publishing" && id !== "episode"),
      );
      const needsCover = audit.violations.some((v) => v.beatId === "cover" && v.hard);
      const needsPublishing = audit.violations.some((v) => v.beatId === "publishing");
      if (needsPublishing) {
        const closing = storyboard.beats.find((b) => b.section === "closing" || b.type === "closing_cta");
        if (closing) failingBeatIds.add(closing.id);
      }
      const targetBeats = failingBeatIds.size
        ? storyboard.beats.filter((b) => failingBeatIds.has(b.id))
        : storyboard.beats;

      const evidenceKeys = new Set(targetBeats.map((b) => b.entryKey).filter((k): k is string => !!k));
      if (needsCover && storyboard.cover.entryKey) evidenceKeys.add(storyboard.cover.entryKey);
      const evidenceLines = [...evidenceKeys].map((k) => {
        const c = selectedByKey.get(k);
        return c ? `【${c.title}】\n${clip(buildCandidateCorpus(c), 1200)}` : "";
      }).filter(Boolean);

      try {
        const repairRes = await chatJson({
          ...route,
          purpose: "wechat_video_repair",
          promptVersion: REPAIR_VERSION,
          attemptTag: job.request,
          subject: `wechat-video-repair:${job.date}@${sha256(stableJson({ violations: audit.violations, ids: [...failingBeatIds] }))}`,
          system: promptText("wechat-video-repair"),
          user: [
            `本期主张：${plan.episodeThesis}`,
            "未通过质检的违规项：",
            ...audit.violations.map((v) => `- [${v.hard ? "硬错误" : "警告"}][${v.beatId}.${v.field}] ${v.detail}`),
            "",
            needsCover ? `待修复封面 JSON：\n${JSON.stringify(storyboard.cover)}` : "",
            `待修复 beats JSON：\n${JSON.stringify(targetBeats)}`,
            needsPublishing ? `待修复 publishing JSON：\n${JSON.stringify(storyboard.publishing)}` : "",
            "",
            "核查用原文证据（只能引用这里出现的事实、公司和数字）：",
            evidenceLines.join("\n\n"),
          ].filter(Boolean).join("\n"),
          schema: RepairDraftSchema,
          temperature: 0.3,
          maxTokens: 3500,
        });
        receiptIds.push(repairRes.receiptId);
        model = repairRes.model;
        usedRepair = true;

        const patchedById = new Map(repairRes.data.beats.map((b) => [b.id, b]));
        if (repairRes.data.cover) {
          storyboard = {
            ...storyboard,
            cover: {
              ...storyboard.cover,
              eyebrow: repairRes.data.cover.eyebrow,
              hookHeadline: repairRes.data.cover.hookHeadline,
              ...(repairRes.data.cover.headlineLines ? { headlineLines: repairRes.data.cover.headlineLines } : {}),
              ...(repairRes.data.cover.highlightWord ? { highlightWord: repairRes.data.cover.highlightWord } : {}),
              teaserStrip: repairRes.data.cover.teaserStrip,
              ...(repairRes.data.cover.artPrompt ? { artPrompt: repairRes.data.cover.artPrompt } : {}),
            },
          };
        }
        if (patchedById.size > 0) {
          repairedBeats = [...patchedById.keys()];
          storyboard = {
            ...storyboard,
            beats: storyboard.beats.map((orig) => {
              const patch = patchedById.get(orig.id);
              if (!patch) return orig;
              const hydrated = hydrateDraftBeat(patch, selectedByN, orig.entryKey ?? leadKey, siteHost);
              return { ...hydrated, entryKey: orig.entryKey ?? hydrated.entryKey };
            }),
          };
        }
        if (repairRes.data.publishing) {
          const patchedTags = normalizeHashtags(repairRes.data.publishing.hashtags);
          storyboard = {
            ...storyboard,
            publishing: {
              debateQuestion: repairRes.data.publishing.debateQuestion,
              pinnedComment: clip(repairRes.data.publishing.pinnedComment || storyboard.publishing.pinnedComment, WECHAT_VIDEO_LIMITS.pinnedCommentMax),
              hashtags: patchedTags,
              caption: clip(repairRes.data.publishing.caption || storyboard.publishing.caption, VIDEO_CAPTION_MAX),
            },
          };
        }
      } catch (repairError) {
        if (repairError instanceof BudgetExceededError || repairError instanceof ReceiptBusyError || repairError instanceof ReceiptUnknownError) {
          throw repairError;
        }
        console.error("[wechat.video.repair]", logError(repairError));
      }
    }

    // ── Final Deterministic Safety Clamp & Report Recording (Zero Silent Title Fallback) ──
    storyboard = applyFinalSafetyGuards(storyboard, selectedByKey);
    audit = auditStoryboard(storyboard, selectedByKey, episodeMeta);
    const surfacedWarnings = [
      ...audit.report.warnings,
      ...audit.report.hardViolations.map((h) => `需人工复核：${h}`),
    ];
    storyboard = {
      ...storyboard,
      targetDurationSec: audit.report.estimatedDurationSec,
      meta: {
        curationDecisions: plan.decisions,
        qualityReport: {
          ...audit.report,
          warnings: surfacedWarnings,
          repairedBeats,
        },
        promptVersions: {
          plan: PLAN_VERSION,
          storyboard: STORYBOARD_VERSION,
          ...(usedRepair ? { repair: REPAIR_VERSION } : {}),
        },
        receiptIds: [...receiptIds],
      },
    };

    const kept = await sql.begin(async (tx) => {
      const updated = await tx`
        UPDATE wechat_videos SET status = 'done', script = ${tx.json(storyboard as never)}, error = NULL, model = ${model},
          receipt_id = ${receiptIds.at(-1) ?? null}, edited_by = NULL, updated_at = now()
        WHERE ${mine}`;
      for (const id of receiptIds) await completeReceipt(tx, id);
      return updated.count > 0;
    });
    return { status: kept ? "done" : "superseded" };
  } catch (error) {
    console.error("[wechat.video]", logError(error));
    // Complete any already-received intermediate receipts if we fail after Pass 1? No — leave receipt
    // semantics intact; only mark the video row failed.
    await sql`UPDATE wechat_videos SET status = 'failed', error = ${failure(error)}, updated_at = now() WHERE ${mine}`;
    return { status: "failed" };
  }
}

// ── Automated Daily Schedule Trigger (Idempotent, Zero Overlap) ───────────────

const AUTO_STALE_MS = 15 * 60_000;
const AUTO_ENRICH_WAIT_MS = 10 * 60_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Unattended daily trigger run by the worker schedule (`wechat.video`).
 * Respects `MODEL_CALLS_ENABLED`, checks column readiness, waits up to 10 minutes past
 * `EDITION_TIMES.daily` for comments/topics enrichment (never deadlocking if they fail),
 * skips cleanly when a storyboard is already queued/writing/done or editor-modified, and
 * generates today's default `editorial_plate` storyboard automatically.
 */
export async function autoWriteWechatVideoScript(
  date?: string,
  opts: { now?: number; enrichWaitMs?: number } = {},
): Promise<{ status: string }> {
  if (!config.modelCallsEnabled) return { status: "disabled" };
  const now = opts.now ?? Date.now();
  const key = date ?? calendarDate(now, config.reportTimeZone);
  const column = await wechatColumn(key);
  if (column.status !== "ready") return { status: column.status };

  const [existing, comments, topics] = await Promise.all([
    sql<{ status: string; edited_by: string | null; updated_at: Date }[]>`
      SELECT status, edited_by, updated_at FROM wechat_videos WHERE report_key = ${key}`,
    wechatComments(key),
    wechatTopics(key),
  ]);
  const row = existing[0];
  if (row) {
    if (row.edited_by !== null) return { status: "edited" };
    if (row.status === "done") return { status: "exists" };
    if ((row.status === "queued" || row.status === "writing") && now - row.updated_at.getTime() < AUTO_STALE_MS) {
      return { status: row.status };
    }
  }

  // Prefer running after wechat.comment and wechat.topics finish, but never wait past the 10-min grace window.
  const editionMs = zonedDateTime(key, EDITION_TIMES.daily, config.reportTimeZone).getTime();
  const waitMs = opts.enrichWaitMs ?? AUTO_ENRICH_WAIT_MS;
  if ((comments.size === 0 || !topics) && now < editionMs + waitMs) {
    return { status: "waiting_enrichment" };
  }

  const request = randomUUID();
  const claimed = await sql.begin(async (tx) => {
    const [locked] = await tx<{ status: string; edited_by: string | null; updated_at: Date }[]>`
      SELECT status, edited_by, updated_at FROM wechat_videos WHERE report_key = ${key} FOR UPDATE`;
    if (locked) {
      if (locked.edited_by !== null || locked.status === "done") return false;
      if ((locked.status === "queued" || locked.status === "writing") && now - locked.updated_at.getTime() < AUTO_STALE_MS) {
        return false;
      }
    }
    await tx`
      INSERT INTO wechat_videos (report_key, status, request, requested_by)
      VALUES (${key}, 'queued', ${request}, 'system:auto')
      ON CONFLICT (report_key) DO UPDATE SET
        status = 'queued', request = EXCLUDED.request, error = NULL,
        requested_by = EXCLUDED.requested_by, updated_at = now()`;
    return true;
  });
  if (!claimed) return { status: "exists" };

  return writeWechatVideoScript({ date: key, request });
}

// ── Live Render Spec Hydration (Zero LLM Calls) ───────────────────────────────

const STATIC_MAIL_PLATE = path.resolve(import.meta.dirname, "../../../..", "apps/web/public/media/art/mail-daily.jpg");
const READING_TAGLINE_ZH = "降临不是一个日期，而是一条曲线。";

interface PlateSource {
  bytes: Buffer | null;
  contentType: "image/jpeg" | "image/webp" | null;
  publicUrl: string | null;
  title?: string;
}

async function loadDailyPlateSource(key: string): Promise<PlateSource> {
  const rows = await sql<{ title_zh: string; preview_file: string }[]>`
    SELECT title_zh, preview_file FROM wallpapers WHERE day <= ${key} ORDER BY day DESC LIMIT 1
  `.catch(() => []);
  const wp = rows[0];
  if (wp?.preview_file && /^preview-[a-f0-9]{64}\.webp$/.test(wp.preview_file)) {
    const filePath = path.join(config.dataDir, "uploads", "wallpapers", wp.preview_file);
    const bytes = await readFile(filePath).catch(() => null);
    return {
      bytes,
      contentType: bytes ? "image/webp" : null,
      publicUrl: `/products/wallpaper/preview/${wp.preview_file}`,
      ...(wp.title_zh ? { title: wp.title_zh } : {}),
    };
  }
  const mailBytes = await readFile(STATIC_MAIL_PLATE).catch(() => null);
  if (mailBytes) {
    return {
      bytes: mailBytes,
      contentType: "image/jpeg",
      publicUrl: "/media/art/mail-daily.jpg",
      title: SITE.name,
    };
  }
  return { bytes: null, contentType: null, publicUrl: null };
}

/**
 * Serves today's daily editorial plate as clean JPEG bytes for `GET /api/wechat-video/:date/plate.jpg`
 * (wallpaper preview transcoded to JPEG when WebP, else static `mail-daily.jpg` fallback).
 */
export async function dailyPlateImage(date: string): Promise<{ body: Buffer; contentType: string } | null> {
  if (!DATE_RE.test(date)) return null;
  const src = await loadDailyPlateSource(date);
  if (!src.bytes) return null;
  if (src.contentType === "image/jpeg") return { body: src.bytes, contentType: "image/jpeg" };
  const { default: sharp } = await import("sharp");
  const jpeg = await sharp(src.bytes).jpeg({ quality: 92 }).toBuffer();
  return { body: jpeg, contentType: "image/jpeg" };
}

/**
 * Resolves the day's editorial plate artwork & WCAG-AA palette for `editorial_plate` linkage.
 * `urlMode: "video_api"` points `imageUrl` at `/api/wechat-video/:date/plate.jpg` for Mac mini CLI pulls;
 * `urlMode: "public"` keeps browser-accessible public URLs for Admin Storyboard Studio iframes.
 */
export async function resolveDailyPlate(key: string, urlMode: "video_api" | "public" = "video_api"): Promise<DailyPlateSpec> {
  const src = await loadDailyPlateSource(key);
  const palette = src.bytes ? await extractDailyPlatePalette(src.bytes) : { ...DEFAULT_EDITORIAL_PALETTE };
  const imageUrl = urlMode === "video_api"
    ? (src.bytes ? `/api/wechat-video/${key}/plate.jpg` : src.publicUrl ?? undefined)
    : (src.publicUrl ?? undefined);
  return {
    ...(imageUrl ? { imageUrl } : {}),
    ...(src.title ? { title: src.title } : {}),
    palette,
  };
}

/** Resolves live Chronicle & Intelligence Cost telemetry shared with the daily email newsletter. */
export async function resolveVideoReading(): Promise<VideoReadingTelemetry | null> {
  try {
    const r = await letterReading("zh");
    if (!r) return null;
    const { epochs, u } = r.axis;
    const currentEpoch = epochs.find((e) => u >= e.from && u < e.to) ?? epochs.at(-1);
    return {
      kardashev: r.kardashev,
      costRatio: r.cost ? Number(r.cost.ratio) : null,
      costReference: r.cost?.reference ?? null,
      halvingMonths: r.cost ? Number(r.cost.halvingMonths) : null,
      epochLabel: currentEpoch?.title ?? "智能体时代",
      epochProgress: Math.max(0, Math.min(1, Number(u) || 0)),
      tagline: READING_TAGLINE_ZH,
    };
  } catch {
    return null;
  }
}

/**
 * Hydrates a stored storyboard with the issue's live printed entries, hot signals, source icons,
 * illustrations, source media assets, daily editorial plate palette, and Chronicle reading telemetry.
 * Beats tied to entries hidden/removed after scripting are dropped cleanly (hook and closing remain intact).
 */
export async function videoSpec(key: string): Promise<WechatVideoRenderSpec | null> {
  const [row, issue] = await Promise.all([wechatVideo(key), printedIssue(key)]);
  if (!row?.script || !issue) return null;
  const storyboard = row.script;
  const [candidates, plate, reading] = await Promise.all([
    assembleVideoCandidates(key, issue),
    resolveDailyPlate(key),
    resolveVideoReading(),
  ]);
  const byKey = new Map(candidates.map((c) => [c.key, c]));

  // Keep hook/closing always; drop story-bound beats whose entry was hidden or removed after scripting
  const beats = storyboard.beats.filter((b) => {
    if (b.section === "hook" || b.section === "closing" || !b.entryKey) return true;
    return byKey.has(b.entryKey);
  }).map((b) => {
    const cand = b.entryKey ? byKey.get(b.entryKey) : undefined;
    if (!cand) return b;
    const primaryMedia = cand.sourceMedia[0];
    const sourceImageUrl = b.sourceImageUrl ?? (primaryMedia ? (primaryMedia.poster ?? primaryMedia.url) : undefined);
    // Keep sourceAssetRef live if illustration was uploaded/found after script generation
    if (b.visualIntent.kind === "source_screenshot" && !b.visualIntent.sourceAssetRef) {
      if (cand.hasIllustration) {
        return {
          ...b,
          ...(sourceImageUrl ? { sourceImageUrl } : {}),
          visualIntent: {
            ...b.visualIntent,
            sourceAssetRef: { kind: "illustration" as const, ref: cand.key, credit: cand.illustrationCredit },
          },
        };
      }
      if (primaryMedia) {
        return {
          ...b,
          ...(sourceImageUrl ? { sourceImageUrl } : {}),
          visualIntent: {
            ...b.visualIntent,
            sourceAssetRef: { kind: primaryMedia.kind === "video" ? "article_video" as const : "article_media" as const, ref: primaryMedia.poster ?? primaryMedia.url, credit: cand.sourceUrl },
          },
        };
      }
    }
    return sourceImageUrl && !b.sourceImageUrl ? { ...b, sourceImageUrl } : b;
  });

  const roleByKey = new Map<string, StoryRole>();
  for (const d of storyboard.meta.curationDecisions) {
    if (d.role !== "skip") roleByKey.set(d.entryKey, d.role);
  }
  const seenKeys = new Set<string>();
  const stories: StoryRefAsset[] = [];
  for (const b of beats) {
    if (!b.entryKey || seenKeys.has(b.entryKey)) continue;
    const cand = byKey.get(b.entryKey);
    if (!cand) continue;
    seenKeys.add(b.entryKey);
    const inferredRole: StoryRole = roleByKey.get(b.entryKey)
      ?? (b.section === "co_lead" ? "co_lead" : b.section === "rapid" ? "rapid_hit" : b.section === "egg" ? "egg" : "lead");
    stories.push({
      key: cand.key,
      role: inferredRole,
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

  const siteHost = new URL(issue.article.readMoreUrl).host;
  const siteOrigin = new URL(issue.article.readMoreUrl).origin;
  const hydratedStoryboard: WechatVideoStoryboard = {
    ...storyboard,
    visualStyle: storyboard.visualStyle ?? "editorial_plate",
    beats,
  };
  const factCheck = extractFactCheckClaims(hydratedStoryboard, byKey);
  const publishPack = buildPlatformPublishPack(hydratedStoryboard, {
    date: key,
    issueNumber: issue.issueNumber,
    site: siteHost,
    siteUrl: siteOrigin,
    stories,
    sourceItems: byKey,
    factCheck,
  });

  return {
    ...hydratedStoryboard,
    date: key,
    issueNumber: issue.issueNumber,
    theme: issue.article.theme,
    site: siteHost,
    stories,
    plate,
    reading,
    factCheck,
    publishPack,
  };
}
