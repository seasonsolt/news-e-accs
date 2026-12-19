// Standalone, zero-DB v2 Storyboard generator for unattended Mac mini daily publishing.
// Hydrates live public e-acc.ai daily reports, hot topics, 4K daily edition plate + WCAG-AA palette,
// and live Chronicle/Cost-of-Intelligence reading telemetry, then runs the real 3-stage editorial
// pipeline (`wechat-video-plan` -> `wechat-video-storyboard` -> `auditStoryboard` -> conditional
// `wechat-video-repair`, up to 2 attempts) via `agy` CLI or an OpenAI-compatible HTTP endpoint.
//
// Usage:
//   node --env-file-if-exists=.env scripts/wechat-video-generate-spec.ts [YYYY-MM-DD]
//     [--base https://e-acc.ai] [--out <spec.json>] [--plate-out <plate.jpg>]
//     [--provider auto|agy|http] [--model <name>]
import { execFileSync, spawn } from "node:child_process";
import { lookup } from "node:dns/promises";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { z } from "zod";
import {
  chronicleNow,
  costReading,
  decimalYear,
  interpolateMetric,
  kardashev,
  type ChronicleResponse,
  type CostIndex,
} from "@aihot/contracts/chronicle";
import { beijingDate } from "@aihot/contracts/time";
import {
  BGM_SECTIONS,
  DELIVERY_EMOTIONS,
  FALLBACK_GRAPHICS,
  SFX_CUES,
  VISUAL_BEAT_TYPES,
  VISUAL_INTENT_KINDS,
  WECHAT_VIDEO_LIMITS,
  type CurationDecision,
  type DailyPlateSpec,
  type EpisodeArchetype,
  type FactCheckReport,
  type PlatformPublishPack,
  type StoryMediaAsset,
  type StoryRefAsset,
  type StoryRole,
  type StoryboardBeat,
  type VideoReadingTelemetry,
  type WechatVideoRenderSpec,
  type WechatVideoStoryboard,
} from "@aihot/contracts/wechat-video";
import { EDITION_WHEN, SITE } from "@aihot/site";
import { promptText, promptVersion } from "../packages/backend/src/editorial/prompts.ts";
import { DEFAULT_EDITORIAL_PALETTE, extractDailyPlatePalette, paletteFromOfficialDailyArt } from "../packages/backend/src/newsletter/daily-palette.ts";
import {
  applyFinalSafetyGuards,
  auditStoryboard,
  buildPlatformPublishPack,
  extractFactCheckClaims,
  matchesCheckedCopy,
  formatPublishPackMarkdown,
  isBadNewsEntry,
  normalizePronunciation,
  type EvidenceCandidate,
  type FactCheckSourceItem,
  type PublishPackBeatTiming,
} from "../packages/backend/src/newsletter/wechat-video-audit.ts";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const STATIC_MAIL_PLATE = path.join(REPO_ROOT, "apps/web/public/media/art/mail-daily.jpg");
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_AGY_MODEL = "gemini-helium-medium";
const DEFAULT_HTTP_BASE = "https://api.deepseek.com/v1";
const DEFAULT_HTTP_MODEL = "deepseek-flash";
const WECHAT_COLUMN = "AI 早报";
const READING_TAGLINE_ZH = "降临不是一个日期，而是一条曲线。";
const MAX_REPAIR_ATTEMPTS = 2;

/** Strict tool-denial sandbox so untrusted external news text can never run commands or read .env. */
const AGY_LOCKDOWN = JSON.stringify({
  toolPermission: "strict",
  allowNonWorkspaceAccess: false,
  permissions: {
    deny: ["read_file(*)", "write_file(*)", "read_url(*)", "execute_url(*)", "command(*)", "mcp(*)"],
  },
});

export type SpecProviderMode = "auto" | "agy" | "http";

export interface GenerateSpecOptions {
  date: string;
  baseUrl: string;
  outPath: string;
  plateOutPath?: string;
  provider: SpecProviderMode;
  model?: string;
}

export interface GenerateSpecSummary {
  date: string;
  issueNumber: number;
  providerUsed: "agy" | "http";
  modelUsed: string;
  outPath: string;
  plateOutPath: string | null;
  plateUrl: string | null;
  publishPackPath: string;
  publishPackMdPath: string;
  factCheckPath: string;
  harvestedSourceImages: number;
  factCheckRedFlags: number;
  qualityScore: number;
  hardViolations: string[];
  warnings: string[];
  beatCount: number;
  estimatedDurationSec: number;
  selectedTitles: Array<{ role: StoryRole; title: string }>;
}

export interface WritePublishPackOptions {
  beatTimings?: readonly PublishPackBeatTiming[];
  sourceItems?: ReadonlyMap<string, FactCheckSourceItem> | readonly FactCheckSourceItem[];
  siteUrl?: string;
}

export interface PublishPackArtifactResult {
  publishPackPath: string;
  publishPackMdPath: string;
  factCheckPath: string;
  publishPack: PlatformPublishPack;
  factCheck: FactCheckReport;
}

// ── Public API Response Shapes ────────────────────────────────────────────────

interface PublicDailyItem {
  title: string;
  summary?: string | null;
  source?: { name?: string };
  links?: { aihot?: string; original?: string };
}

interface PublicDailyResponse {
  report?: {
    date?: string;
    lead?: { title?: string; leadParagraph?: string } | null;
    sections?: Array<{ label: string; items: PublicDailyItem[] }>;
    flashes?: PublicDailyItem[];
  };
}

interface SiteReportItem {
  itemId?: string | null;
  title: string;
  summary?: string | null;
  sourceName?: string;
  sourceUrl?: string;
  sourceIconUrl?: string | null;
  firstParty?: boolean;
  otherSources?: number;
  followUp?: string | null;
  picture?: { url?: string; width?: number | null; height?: number | null } | null;
  related?: Array<{ title?: string; sourceName?: string }>;
}

interface SiteReportResponse {
  issueNumber?: number;
  leadItemId?: string | null;
  sections?: Array<{ label: string; items: SiteReportItem[] }>;
}

interface HotTopicsResponse {
  items?: Array<{
    rank: number;
    id: string;
    title: string;
    sourceCount?: number;
    participantCount?: number;
    sourceNames?: string[];
  }>;
}

interface StandaloneCandidate extends EvidenceCandidate {
  key: string;
  section: string;
  firstParty: boolean;
  sourceUrl: string;
  sourceIconUrl: string | null;
  sourceMedia: StoryMediaAsset[];
  hotRank: number | null;
  heat: number | null;
  preScore: number;
  badNews: boolean;
  isDailyLead: boolean;
}

// ── Zod Schemas for 3-Stage LLM Output ────────────────────────────────────────

const SentimentSchema = z
  .string()
  .transform((raw): "up" | "alert" | "neutral" => {
    const s = raw.trim().toLowerCase();
    if (s === "up" || s === "positive" || s === "good" || s === "bullish" || s === "gain") return "up";
    if (s === "alert" || s === "down" || s === "negative" || s === "warning" || s === "warn" || s === "risk" || s === "bad") return "alert";
    return "neutral";
  })
  .optional()
  .catch("neutral");

const PairSchema = z
  .array(z.string().trim().min(1))
  .transform((arr): [string, string] | undefined => (arr.length >= 2 ? [arr[0]!, arr[1]!] : undefined))
  .optional()
  .catch(undefined);

const PlanSchema = z.object({
  archetype: z.enum(["headline_deep_dive", "thematic_clash", "big_release_special"]).catch("headline_deep_dive"),
  episodeThesis: z.string().trim().min(4),
  bgmProfile: z.object({
    genre: z.string().trim().min(1).catch("morning_observatory"),
    bpm: z.number().transform((n) => Math.max(70, Math.min(160, Math.round(n)))).catch(108),
    moodArc: z.string().trim().min(1).catch("crisp_hook -> analytical -> driving -> resolve"),
  }).catch({ genre: "morning_observatory", bpm: 108, moodArc: "crisp_hook -> analytical -> driving -> resolve" }),
  assignments: z.array(
    z.object({
      n: z.number().int().min(1),
      role: z.enum(["lead", "co_lead", "rapid_hit", "egg", "skip"]).catch("skip"),
      reason: z.string().trim().min(1).catch("自动分配"),
    }),
  ).min(1),
});

const BeatDraftSchema = z.object({
  id: z.string().trim().min(1),
  section: z.enum(["hook", "lead", "co_lead", "rapid", "egg", "closing"]),
  type: z.enum(VISUAL_BEAT_TYPES),
  entryN: z.number().int().min(1).nullable().optional().catch(null),
  kicker: z.string().trim().min(1).catch("焦点"),
  roleLabel: z.string().trim().optional().catch(undefined),
  headline: z.string().trim().optional().catch(undefined),
  subline: z.string().trim().optional().catch(undefined),
  colorMood: z.enum(["brand_default", "heat_alert", "cool_analytical", "wry_contrast"]).catch("brand_default"),
  narrationDisplay: z.string().trim().min(1),
  narrationSpoken: z.string().trim().optional().catch(undefined),
  pronunciationHints: z.array(z.object({ display: z.string(), spoken: z.string() })).catch([]),
  highlightKeywords: z.array(z.string()).catch([]),
  delivery: z.object({
    emotion: z.enum(DELIVERY_EMOTIONS).catch("analytical"),
    pace: z.enum(["fast", "medium", "measured"]).catch("medium"),
    pauseBeforeMs: z.number().transform((n) => Math.max(0, Math.min(1500, Math.round(n)))).catch(200),
    pauseAfterMs: z.number().transform((n) => Math.max(0, Math.min(1500, Math.round(n)))).catch(240),
    instructOverride: z.string().optional().catch(undefined),
  }).catch({ emotion: "analytical", pace: "medium", pauseBeforeMs: 200, pauseAfterMs: 240 }),
  sfxCue: z.enum(SFX_CUES).catch("whoosh"),
  bgmSection: z.enum(BGM_SECTIONS).catch("bed_analytical"),
  metric: z.object({
    value: z.string(),
    unit: z.string().optional().catch(undefined),
    label: z.string(),
    delta: z.string().optional().catch(undefined),
    sentiment: SentimentSchema,
    series: z.array(z.number().finite()).transform((a) => a.slice(0, 16)).optional().catch(undefined),
  }).optional().catch(undefined),
  comparison: z.object({
    beforeLabel: z.string(),
    beforeText: z.string(),
    afterLabel: z.string(),
    afterText: z.string(),
    verdict: z.string().optional().catch(undefined),
  }).optional().catch(undefined),
  quote: z.object({
    text: z.string(),
    attribution: z.string(),
    role: z.string().optional().catch(undefined),
  }).optional().catch(undefined),
  bullets: z.array(z.string()).transform((a) => a.slice(0, WECHAT_VIDEO_LIMITS.maxBullets)).optional().catch(undefined),
  entities: z.array(z.object({ name: z.string(), role: z.string().optional().catch(undefined), highlight: z.boolean().optional().catch(undefined) })).transform((a) => a.slice(0, 6)).optional().catch(undefined),
  sourceEvidence: z.object({
    domain: z.string().optional().catch(undefined),
    sourceName: z.string().optional().catch(undefined),
    firstParty: z.boolean().optional().catch(undefined),
    otherSources: z.number().int().min(0).optional().catch(undefined),
    highlightExcerpt: z.string().optional().catch(undefined),
    focusBand: z.object({ yPct: z.number(), hPct: z.number() }).optional().catch(undefined),
  }).optional().catch(undefined),
  cta: z.object({
    question: z.string(),
    options: PairSchema,
    siteLabel: z.string().optional().catch(undefined),
    footerNote: z.string().optional().catch(undefined),
  }).optional().catch(undefined),
  visualIntent: z.object({
    kind: z.enum(VISUAL_INTENT_KINDS).catch("procedural"),
    prompt: z.string().optional().catch(undefined),
    motionPrompt: z.string().optional().catch(undefined),
    fallbackGraphic: z.enum(FALLBACK_GRAPHICS).catch("stat_poster"),
    useSourceMedia: z.boolean().optional().catch(undefined),
  }).catch({ kind: "procedural", fallbackGraphic: "stat_poster" }),
});

const CoverDraftSchema = z.object({
  eyebrow: z.string().trim().min(1),
  hookHeadline: z.string().trim().min(1),
  headlineLines: PairSchema,
  highlightWord: z.string().optional().catch(undefined),
  teaserStrip: z.string().trim().catch(""),
  entryN: z.number().int().min(1).nullable().optional().catch(null),
  artPrompt: z.string().optional().catch(undefined),
});

const PublishingDraftSchema = z.object({
  debateQuestion: z.string().trim().min(1),
  pinnedComment: z.string().trim().min(1),
  hashtags: z.array(z.string()).catch([]),
  caption: z.string().trim().min(1),
});

const StoryboardDraftSchema = z.object({
  cover: CoverDraftSchema,
  beats: z.array(BeatDraftSchema).min(4),
  publishing: PublishingDraftSchema,
});

const RepairDraftSchema = z.object({
  cover: CoverDraftSchema.optional(),
  beats: z.array(BeatDraftSchema).default([]),
  publishing: PublishingDraftSchema.optional(),
});

// ── General Helpers ───────────────────────────────────────────────────────────

function clip(text: string, max: number): string {
  const chars = Array.from(text.trim());
  return chars.length <= max ? chars.join("") : chars.slice(0, max - 1).join("") + "…";
}

function monthDay(date: string): string {
  const [, m, d] = date.split("-").map(Number);
  return `${m} 月 ${d} 日`;
}

function idFromAihotLink(url?: string): string {
  if (!url) return "";
  const idx = url.indexOf("/items/");
  return idx >= 0 ? url.slice(idx + "/items/".length).split(/[?#]/)[0] ?? "" : "";
}

function hostOf(url: string | null | undefined, fallback: string): string {
  if (!url) return fallback;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return fallback;
  }
}

function slugToTitle(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(" ");
}

export function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fenced ? fenced[1]! : trimmed).trim();
  try {
    return JSON.parse(body);
  } catch {
    const start = body.indexOf("{");
    const end = body.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(body.slice(start, end + 1));
    throw new Error(`Model response did not contain valid JSON: ${body.slice(0, 220)}`);
  }
}

export async function fetchText(url: string, timeoutMs = 20_000): Promise<{ status: number; text: string }> {
  const res = await fetch(url, {
    headers: { "user-agent": SITE.crawlerName, accept: "application/json, text/html;q=0.9" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  return { status: res.status, text: await res.text() };
}

export async function fetchJsonOrNull<T>(url: string, timeoutMs = 20_000): Promise<T | null> {
  try {
    const { status, text } = await fetchText(url, timeoutMs);
    if (status !== 200) return null;
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

// ── Standalone Zero-Codex LLM Providers (`agy` CLI & OpenAI-Compatible HTTP) ──

export function resolveAgyBin(): string | null {
  const candidates = [
    process.env.AGY_BIN?.trim() || "",
    path.join(homedir(), ".local/bin/agy"),
    "/opt/homebrew/bin/agy",
    "/usr/local/bin/agy",
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  try {
    const found = execFileSync("which", ["agy"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return found && existsSync(found) ? found : null;
  } catch {
    return null;
  }
}

export interface HttpLlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  extra: Record<string, unknown>;
}

export function resolveHttpConfig(modelOverride?: string): HttpLlmConfig | null {
  const xjjkKey = process.env.XJJK_DEEPSEEK_KEY?.trim() || "";
  const xjjkUrl = process.env.XJJK_DEEPSEEK_URL?.trim() || "";
  if (xjjkKey && xjjkUrl) {
    return {
      baseUrl: xjjkUrl.replace(/\/+$/, ""),
      apiKey: xjjkKey,
      model: modelOverride || "deepseek-v4.1-flash",
      extra: { thinking: { type: "disabled" } },
    };
  }
  const apiKey = process.env.LLM_API_KEY?.trim() || process.env.DEEPSEEK_API_KEY?.trim() || "";
  if (!apiKey) return null;
  const baseUrl = (
    process.env.LLM_API_KEY?.trim()
      ? process.env.LLM_BASE_URL?.trim() || DEFAULT_HTTP_BASE
      : process.env.DEEPSEEK_BASE_URL?.trim() || DEFAULT_HTTP_BASE
  ).replace(/\/+$/, "");
  const model = modelOverride || process.env.LLM_MODEL?.trim() || DEFAULT_HTTP_MODEL;
  let extra: Record<string, unknown> = {};
  if (process.env.LLM_EXTRA_JSON?.trim()) {
    try {
      const parsed = JSON.parse(process.env.LLM_EXTRA_JSON);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) extra = parsed as Record<string, unknown>;
    } catch {
      // ignore malformed extra json
    }
  }
  return { baseUrl, apiKey, model, extra };
}

export async function runAgyRaw(bin: string, model: string, prompt: string, timeoutMs = 180_000): Promise<string> {
  const work = await mkdtemp(path.join(tmpdir(), "eacc-agy-spec-"));
  try {
    const args = [
      "--input-format", "stream-json",
      "--output-format", "stream-json",
      "--model", model,
      "--disable-slash-commands",
      "--sandbox",
      "--settings", AGY_LOCKDOWN,
      `--print-timeout=${Math.ceil(timeoutMs / 1000)}s`,
      "-p=",
    ];
    const input = `${JSON.stringify({ event: "user", message: { role: "user", content: prompt } })}\n`;
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn(bin, args, { cwd: work, stdio: ["pipe", "pipe", "pipe"] });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`agy timed out after ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs + 25_000);
      child.stdout.on("data", (d: Buffer) => out.push(d));
      child.stderr.on("data", (d: Buffer) => err.push(d));
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          const msg = Buffer.concat(err).toString("utf8").trim() || Buffer.concat(out).toString("utf8").trim();
          reject(new Error(`agy exited ${code}: ${msg.slice(0, 400)}`));
          return;
        }
        resolve(Buffer.concat(out).toString("utf8"));
      });
      child.stdin.end(input);
    });

    type AgyEvent = {
      event?: string;
      step_update?: { step_type?: string; tool_name?: string };
      result?: { status?: string; response?: string; error?: string; denied_actions?: unknown[] };
    };
    let result: AgyEvent["result"] | null = null;
    const tools = new Set<string>();
    for (const line of stdout.split("\n")) {
      if (!line.startsWith("{")) continue;
      let ev: AgyEvent;
      try {
        ev = JSON.parse(line) as AgyEvent;
      } catch {
        continue;
      }
      if (ev.event === "step_update" && ev.step_update?.step_type === "tool") {
        tools.add(ev.step_update.tool_name ?? "tool");
      } else if (ev.event === "result") {
        result = ev.result ?? null;
      }
    }
    if (!result) throw new Error("agy completed without a result event");
    if (result.status !== "SUCCESS") throw new Error(`agy failed: ${String(result.error ?? result.status).slice(0, 400)}`);
    if (tools.size || result.denied_actions?.length) throw new Error(`agy attempted tool use (${[...tools].join(", ")})`);
    if (!result.response?.trim()) throw new Error("agy returned empty response");
    return result.response;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export async function runHttpRaw(
  http: HttpLlmConfig,
  system: string,
  user: string,
  temperature: number,
  maxTokens: number,
  timeoutMs = 180_000,
): Promise<string> {
  const send = async (withJsonMode: boolean, tokenCap: number) => {
    const body: Record<string, unknown> = {
      ...http.extra,
      model: http.model,
      temperature,
      max_tokens: tokenCap,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      ...(withJsonMode ? { response_format: { type: "json_object" } } : {}),
    };
    const res = await fetch(`${http.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${http.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    return { status: res.status, text };
  };

  let tokenCap = maxTokens;
  let withJsonMode = true;
  let resp = await send(withJsonMode, tokenCap);
  if (resp.status === 400 && /max_tokens/i.test(resp.text) && tokenCap > 8192) {
    tokenCap = 8192;
    resp = await send(withJsonMode, tokenCap);
  }
  if (resp.status === 400 && /response_format/i.test(resp.text)) {
    withJsonMode = false;
    resp = await send(withJsonMode, tokenCap);
  }
  if (resp.status !== 200) {
    throw new Error(`HTTP LLM ${resp.status}: ${resp.text.slice(0, 400)}`);
  }
  const parsed = JSON.parse(resp.text) as { choices?: Array<{ message?: { content?: string } }> };
  const content = parsed.choices?.[0]?.message?.content;
  if (!content?.trim()) throw new Error("HTTP LLM returned empty message content");
  return content;
}

class StandaloneLlmClient {
  private activeProvider: "agy" | "http";
  private agyBin: string | null;
  private httpCfg: HttpLlmConfig | null;
  private agyModel: string;
  private mode: SpecProviderMode;

  constructor(mode: SpecProviderMode, modelOverride?: string) {
    this.mode = mode;
    this.agyBin = resolveAgyBin();
    this.httpCfg = resolveHttpConfig(modelOverride);
    this.agyModel = modelOverride || DEFAULT_AGY_MODEL;

    if (mode === "agy") {
      if (!this.agyBin) throw new Error("--provider agy requested, but `agy` binary was not found (set AGY_BIN)");
      this.activeProvider = "agy";
    } else if (mode === "http") {
      if (!this.httpCfg) throw new Error("--provider http requested, but neither LLM_API_KEY nor DEEPSEEK_API_KEY is set");
      this.activeProvider = "http";
    } else {
      if (this.agyBin) this.activeProvider = "agy";
      else if (this.httpCfg) this.activeProvider = "http";
      else throw new Error("No LLM provider available: log in to `agy` CLI or configure LLM_API_KEY / DEEPSEEK_API_KEY");
    }
  }

  get provider(): "agy" | "http" {
    return this.activeProvider;
  }

  get model(): string {
    return this.activeProvider === "agy" ? this.agyModel : (this.httpCfg?.model ?? DEFAULT_HTTP_MODEL);
  }

  async callJson<S extends z.ZodType>(
    label: string,
    system: string,
    user: string,
    schema: S,
    opts: { temperature?: number; maxTokens?: number } = {},
  ): Promise<z.infer<S>> {
    const t0 = Date.now();
    const invoke = async (): Promise<string> => {
      if (this.activeProvider === "agy") {
        const combined = `${system}\n\n${user}\n\n只输出合法 JSON 对象，不要 markdown 代码块或额外说明。`;
        return runAgyRaw(this.agyBin!, this.agyModel, combined);
      }
      return runHttpRaw(this.httpCfg!, system, user, opts.temperature ?? 0.5, opts.maxTokens ?? 5000);
    };

    let rawText: string;
    try {
      console.error(`[spec-gen] ${label} via ${this.activeProvider} (${this.model})...`);
      rawText = await invoke();
    } catch (err) {
      if (this.mode === "auto" && this.activeProvider === "agy" && this.httpCfg) {
        console.error(`[spec-gen] agy failed (${err instanceof Error ? err.message : String(err)}); falling back to HTTP LLM (${this.httpCfg.model})...`);
        this.activeProvider = "http";
        rawText = await invoke();
      } else {
        throw err;
      }
    }

    console.error(`[spec-gen] ${label} finished in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    return schema.parse(extractJsonObject(rawText));
  }
}

// ── Live Plate & Telemetry Hydration ──────────────────────────────────────────

export interface OfficialDailyArtTheme {
  slug: string | null;
  paper: string | null;
  ink: string | null;
  accent: string | null;
  focusPct: number | null;
}

/** Parses e-acc.ai's official per-day edition theme variables directly from `/zh/daily/YYYY-MM-DD` HTML. */
export function extractOfficialDailyArtFromHtml(html: string): OfficialDailyArtTheme {
  const slug = html.match(/data-daily-art="([a-z0-9-]+)"/i)?.[1] ?? null;
  const paper = html.match(/--daily-art-paper\s*:\s*(#[0-9a-fA-F]{3,6})/i)?.[1] ?? null;
  const ink = html.match(/--daily-art-ink\s*:\s*(#[0-9a-fA-F]{3,6})/i)?.[1] ?? null;
  const accent = html.match(/--daily-art-accent\s*:\s*(#[0-9a-fA-F]{3,6})/i)?.[1] ?? null;
  const focusRaw = html.match(/--daily-art-focus\s*:\s*(\d+(?:\.\d+)?)%/i)?.[1];
  const focusPct = focusRaw !== undefined && Number.isFinite(Number(focusRaw))
    ? Math.max(0, Math.min(100, Number(focusRaw)))
    : null;
  return { slug, paper, ink, accent, focusPct };
}

export async function hydratePlate(
  baseUrl: string,
  date: string,
  plateOutPath?: string,
): Promise<{ plate: DailyPlateSpec; plateOutPath: string | null; plateUrl: string | null }> {
  let matchedPath: string | null = null;
  let slugTitle: string | undefined;
  let officialArt: OfficialDailyArtTheme | null = null;

  try {
    const html = await fetchText(`${baseUrl}/zh/daily/${date}`, 20_000);
    if (html.status === 200) {
      officialArt = extractOfficialDailyArtFromHtml(html.text);
      const matches = [...new Set(html.text.match(/\/media\/art\/daily-editions\/[A-Za-z0-9._-]+\.(?:webp|jpg|jpeg|png)/g) ?? [])];
      const master3840 = matches.find((m) => m.includes("-3840."));
      const master1600 = matches.find((m) => m.includes("-1600."));
      matchedPath = master3840 ?? master1600 ?? matches[0] ?? null;
      if (matchedPath) {
        const baseName = officialArt.slug
          ?? path.basename(matchedPath).replace(/-(?:3840|1600|800)\.[a-z]+$/i, "").replace(/\.[a-z]+$/i, "");
        if (baseName) slugTitle = `${slugToTitle(baseName)} · 每日画刊`;
      }
    }
  } catch {
    // non-fatal; fall back to static plate
  }

  let rawBytes: Buffer | null = null;
  let plateUrl: string | null = matchedPath ? `${baseUrl}${matchedPath}` : null;

  if (plateUrl) {
    try {
      const res = await fetch(plateUrl, {
        headers: { "user-agent": SITE.crawlerName, accept: "image/webp,image/jpeg,image/png,*/*;q=0.8" },
        signal: AbortSignal.timeout(30_000),
      });
      if (res.ok) rawBytes = Buffer.from(await res.arrayBuffer());
      else plateUrl = null;
    } catch {
      plateUrl = null;
    }
  }

  if (!rawBytes && existsSync(STATIC_MAIL_PLATE)) {
    rawBytes = await readFile(STATIC_MAIL_PLATE).catch(() => null);
    if (rawBytes && !plateUrl) plateUrl = `${baseUrl}/media/art/mail-daily.jpg`;
  }

  if (!rawBytes) {
    const fallbackPalette = officialArt?.paper && officialArt.ink && officialArt.accent
      ? paletteFromOfficialDailyArt({ paper: officialArt.paper, ink: officialArt.ink, accent: officialArt.accent })
      : { ...DEFAULT_EDITORIAL_PALETTE };
    return {
      plate: { palette: fallbackPalette },
      plateOutPath: null,
      plateUrl: null,
    };
  }

  // Crop cleanly to 16:9 1920x1080 JPEG, honoring e-acc.ai's official `--daily-art-focus` X focal point when available.
  const meta = await sharp(rawBytes).metadata().catch(() => null);
  let plateJpeg: Buffer;
  if (officialArt?.focusPct !== null && officialArt?.focusPct !== undefined && meta?.width && meta.height && meta.width / meta.height > 1.85) {
    const cropH = meta.height;
    const cropW = Math.min(meta.width, Math.round((cropH * 16) / 9));
    const centerX = Math.round((officialArt.focusPct / 100) * meta.width);
    const left = Math.max(0, Math.min(meta.width - cropW, Math.round(centerX - cropW / 2)));
    plateJpeg = await sharp(rawBytes)
      .extract({ left, top: 0, width: cropW, height: cropH })
      .resize(1920, 1080, { fit: "fill" })
      .jpeg({ quality: 92, mozjpeg: true })
      .toBuffer();
  } else {
    plateJpeg = await sharp(rawBytes)
      .resize(1920, 1080, { fit: "cover", position: sharp.strategy.attention })
      .jpeg({ quality: 92, mozjpeg: true })
      .toBuffer();
  }

  // Prefer e-acc.ai's official daily edition CSS tokens 1:1; fall back to image palette extraction only when absent.
  const palette = officialArt?.paper && officialArt.ink && officialArt.accent
    ? paletteFromOfficialDailyArt({ paper: officialArt.paper, ink: officialArt.ink, accent: officialArt.accent })
    : await extractDailyPlatePalette(plateJpeg);

  let savedPlatePath: string | null = null;
  if (plateOutPath) {
    await mkdir(path.dirname(plateOutPath), { recursive: true });
    await writeFile(plateOutPath, plateJpeg);
    savedPlatePath = plateOutPath;
  }

  return {
    plate: {
      ...(plateUrl ? { imageUrl: plateUrl } : {}),
      ...(slugTitle ? { title: slugTitle } : { title: SITE.name }),
      palette,
    },
    plateOutPath: savedPlatePath,
    plateUrl,
  };
}

async function hydrateReading(baseUrl: string): Promise<VideoReadingTelemetry | null> {
  const [costIndex, chronicle] = await Promise.all([
    fetchJsonOrNull<CostIndex>(`${baseUrl}/api/site/indices/cost-of-intelligence`),
    fetchJsonOrNull<ChronicleResponse>(`${baseUrl}/api/site/chronicle?lang=zh`),
  ]);

  if (!chronicle) return null;
  const axis = chronicleNow(chronicle, null);
  const energy = chronicle.metrics.find((m) => m.key === "energy");
  const nowYear = decimalYear(Date.now());
  const watts = energy ? interpolateMetric(energy.points, nowYear, nowYear, energy.forecastFrom) : null;
  const kValue = watts === null ? null : Math.round(kardashev(watts) * 1000) / 1000;
  const cost = costIndex ? costReading(costIndex) : null;

  return {
    kardashev: kValue,
    costRatio: cost ? Number(cost.ratio) : null,
    costReference: cost?.reference ?? null,
    halvingMonths: cost ? Number(cost.halvingMonths) : null,
    epochLabel: "智能体时代",
    epochProgress: axis ? Math.max(0, Math.min(1, Number(axis.u) || 0)) : 0.93,
    tagline: READING_TAGLINE_ZH,
  };
}

// ── Candidate Hydration from Public Endpoints ─────────────────────────────────

async function hydrateCandidates(
  baseUrl: string,
  date: string,
): Promise<{ issueNumber: number; candidates: StandaloneCandidate[]; siteHost: string }> {
  const zhRes = await fetchText(`${baseUrl}/api/v1/dailies/${date}?lang=zh`, 20_000);
  if (zhRes.status !== 200) {
    throw new Error(`Daily ${date} is not available yet at ${baseUrl}/api/v1/dailies/${date}?lang=zh (HTTP ${zhRes.status})`);
  }
  const dailyZh = JSON.parse(zhRes.text) as PublicDailyResponse;
  const sections = dailyZh.report?.sections ?? [];
  if (!sections.length) throw new Error(`Daily ${date} returned no sections`);

  const [dailyEn, siteReport, hotTopics] = await Promise.all([
    fetchJsonOrNull<PublicDailyResponse>(`${baseUrl}/api/v1/dailies/${date}?lang=en`),
    fetchJsonOrNull<SiteReportResponse>(`${baseUrl}/api/site/reports/daily/${date}?lang=zh`),
    fetchJsonOrNull<HotTopicsResponse>(`${baseUrl}/api/v1/hot-topics?lang=zh`),
  ]);

  const enById = new Map<string, PublicDailyItem>();
  for (const s of dailyEn?.report?.sections ?? []) {
    for (const it of s.items) {
      const id = idFromAihotLink(it.links?.aihot);
      if (id) enById.set(id, it);
    }
  }

  const siteById = new Map<string, SiteReportItem>();
  for (const s of siteReport?.sections ?? []) {
    for (const it of s.items) {
      if (it.itemId) siteById.set(it.itemId, it);
    }
  }

  const hotById = new Map((hotTopics?.items ?? []).map((h) => [h.id, h]));
  const leadItemId = siteReport?.leadItemId ?? null;
  const leadTitle = dailyZh.report?.lead?.title?.trim() ?? "";

  const candidates: StandaloneCandidate[] = [];
  const seen = new Set<string>();

  for (const sec of sections) {
    for (const it of sec.items) {
      const key = idFromAihotLink(it.links?.aihot) || `item-${candidates.length + 1}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const en = enById.get(key);
      const siteItem = siteById.get(key);
      const hot = hotById.get(key);
      const title = it.title.trim();
      const body = (it.summary ?? siteItem?.summary ?? "").trim();
      const sourceName = it.source?.name ?? siteItem?.sourceName ?? SITE.name;
      const sourceUrl = it.links?.original ?? siteItem?.sourceUrl ?? `${baseUrl}/daily/${date}`;
      const isDailyLead = (leadItemId !== null && key === leadItemId) || (!!leadTitle && title === leadTitle);
      const firstParty = Boolean(siteItem?.firstParty);
      const otherSources = Math.max(siteItem?.otherSources ?? 0, hot?.sourceCount ? Math.max(0, hot.sourceCount - 1) : 0);
      const relatedTitles = (siteItem?.related ?? []).map((r) => r.title).filter((t): t is string => Boolean(t));
      const followUpNote = siteItem?.followUp ? `${siteItem.followUp} 的早报报道过此事，这里是最新进展` : null;

      const excerptParts = [
        en?.summary ? `English summary: ${en.summary}` : "",
        relatedTitles.length ? `相关报道：${relatedTitles.slice(0, 3).join("；")}` : "",
      ].filter(Boolean);
      const excerpt = excerptParts.length ? excerptParts.join("\n") : null;
      const badNews = isBadNewsEntry({ title, body, excerpt });

      const sourceMedia: StoryMediaAsset[] = [];
      if (siteItem?.picture?.url) {
        const picUrl = siteItem.picture.url.startsWith("http") ? siteItem.picture.url : `${baseUrl}${siteItem.picture.url}`;
        sourceMedia.push({
          kind: "image",
          url: picUrl,
          width: siteItem.picture.width ?? null,
          height: siteItem.picture.height ?? null,
        });
      }

      let preScore = 70;
      if (isDailyLead) preScore += 20;
      if (hot) preScore += Math.max(4, 14 - hot.rank * 2);
      if (firstParty) preScore += 6;
      if (otherSources >= 2) preScore += 6;
      else if (otherSources === 1) preScore += 3;
      if (/模型|产品/.test(sec.label)) preScore += 4;
      if (/技巧|观点/.test(sec.label)) preScore -= 5;
      preScore = Math.max(40, Math.min(99, preScore));

      candidates.push({
        key,
        section: sec.label,
        title,
        originalTitle: en?.title ?? null,
        body,
        comment: null,
        followUpNote,
        related: relatedTitles,
        sourceName,
        sourceUrl,
        sourceIconUrl: siteItem?.sourceIconUrl
          ? (siteItem.sourceIconUrl.startsWith("http") ? siteItem.sourceIconUrl : `${baseUrl}${siteItem.sourceIconUrl}`)
          : null,
        sourceMedia,
        firstParty,
        otherSources,
        hotRank: hot?.rank ?? null,
        heat: hot ? Number((10 + (hot.sourceCount ?? 1) * 2.5).toFixed(1)) : null,
        hotSourceNames: hot?.sourceNames ?? [],
        hotParticipantCount: hot?.participantCount ?? null,
        excerpt,
        storyDigest: null,
        factSummary: null,
        evidenceQuote: null,
        badNews,
        preScore,
        isDailyLead,
      });
    }
  }

  candidates.sort((a, b) => Number(b.isDailyLead) - Number(a.isDailyLead) || b.preScore - a.preScore);

  return {
    issueNumber: siteReport?.issueNumber ?? 1,
    candidates,
    siteHost: hostOf(baseUrl, new URL(SITE.defaultUrl).host),
  };
}

// ── SSRF-Safe Primary Article Visual Harvesting (og:image / twitter:image) ───

const MAX_HTML_HEAD_BYTES = 256 * 1024;
const OG_IMAGE_JUNK_RE = /(?:^data:|\.svg(?:$|\?)|\.ico(?:$|\?)|\/favicon|favicon\.|apple-touch-icon|(?:^|[\/_.-])(?:icon|logo|avatar|sprite|pixel)(?:[\/_.-]|$)|1x1|spacer|blank\.(?:gif|png)|default[-_]?og|placeholder|tracking|beacon)/i;

export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase();
  const ver = isIP(clean);
  if (ver === 4) {
    const parts = clean.split(".").map(Number);
    const [a, b] = parts;
    if (a === undefined || b === undefined) return true;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  if (ver === 6) {
    if (clean === "::" || clean === "::1") return true;
    if (clean.startsWith("fe80:") || clean.startsWith("fe9") || clean.startsWith("fea") || clean.startsWith("feb")) return true; // link-local fe80::/10
    if (clean.startsWith("fc") || clean.startsWith("fd")) return true; // ULA fc00::/7
    if (clean.startsWith("ff")) return true; // multicast
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(clean)?.[1];
    if (mapped) return isPrivateOrReservedIp(mapped);
    return false;
  }
  return true;
}

export async function isSafePublicUrl(rawUrl: string): Promise<URL | null> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return null;
  }
  if (isIP(host)) {
    return isPrivateOrReservedIp(host) ? null : parsed;
  }
  try {
    const records = await lookup(host, { all: true, verbatim: true });
    if (!records.length) return null;
    for (const r of records) {
      if (isPrivateOrReservedIp(r.address)) return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function decodeHtmlAttr(s: string): string {
  return s
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .trim();
}

function parseMetaTagContent(tag: string): { key: string; content: string } | null {
  const propMatch = /\b(?:property|name)\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(tag);
  const contentMatch = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
  const key = (propMatch?.[1] ?? propMatch?.[2] ?? "").trim().toLowerCase();
  const content = decodeHtmlAttr(contentMatch?.[1] ?? contentMatch?.[2] ?? "");
  if (!key || !content) return null;
  return { key, content };
}

export function extractOgImageFromHtml(html: string, pageUrl: string): { url: string; alt: string | null } | null {
  const headEnd = html.search(/<\/head>/i);
  const slice = headEnd > 0 ? html.slice(0, headEnd + 7) : html.slice(0, MAX_HTML_HEAD_BYTES);
  const metas = new Map<string, string>();
  for (const m of slice.matchAll(/<meta\b[^>]*>/gi)) {
    const parsed = parseMetaTagContent(m[0]);
    if (!parsed) continue;
    if (!metas.has(parsed.key)) metas.set(parsed.key, parsed.content);
  }
  const candidates = [
    metas.get("og:image:secure_url"),
    metas.get("og:image"),
    metas.get("twitter:image"),
    metas.get("twitter:image:src"),
  ].filter((u): u is string => Boolean(u));

  const alt = metas.get("og:image:alt") ?? metas.get("twitter:image:alt") ?? null;

  for (const raw of candidates) {
    if (OG_IMAGE_JUNK_RE.test(raw)) continue;
    let resolved: URL;
    try {
      resolved = new URL(raw, pageUrl);
    } catch {
      continue;
    }
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") continue;
    if (OG_IMAGE_JUNK_RE.test(resolved.href)) continue;
    return { url: resolved.href, alt };
  }
  return null;
}

/**
 * Safely fetches an external article's HTML head and extracts a clean raster `og:image` / `twitter:image`.
 * Enforces public-IP SSRF checks on initial URL, every redirect hop, and the resolved image URL.
 * Never throws: returns `null` on timeout, non-HTML response, SSRF rejection, or missing/junk image.
 */
export async function harvestArticleOgImage(
  articleUrl: string,
  opts?: { timeoutMs?: number },
): Promise<{ url: string; alt: string | null } | null> {
  const timeoutMs = opts?.timeoutMs ?? 5_000;
  let currentUrl = articleUrl;

  try {
    let response: Response | null = null;
    for (let hop = 0; hop <= 3; hop++) {
      const safe = await isSafePublicUrl(currentUrl);
      if (!safe) return null;
      const res = await fetch(safe.href, {
        method: "GET",
        redirect: "manual",
        headers: {
          "user-agent": `e-acc-editorial-bot/1.0 (+${SITE.defaultUrl})`,
          accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
        },
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        await res.body?.cancel().catch(() => {});
        if (!loc) return null;
        currentUrl = new URL(loc, safe.href).href;
        continue;
      }

      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
      response = res;
      break;
    }

    if (!response) return null;
    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    if (!contentType.includes("text/html") && !contentType.includes("application/xhtml+xml")) {
      await response.body?.cancel().catch(() => {});
      return null;
    }

    const reader = response.body?.getReader();
    if (!reader) return null;
    let total = 0;
    const decoder = new TextDecoder("utf-8", { fatal: false });
    let html = "";

    try {
      while (total < MAX_HTML_HEAD_BYTES) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value) continue;
        const remaining = MAX_HTML_HEAD_BYTES - total;
        const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
        total += slice.byteLength;
        html += decoder.decode(slice, { stream: true });
        if (/<\/head>/i.test(html)) break;
      }
      html += decoder.decode();
    } finally {
      await reader.cancel().catch(() => {});
    }

    const extracted = extractOgImageFromHtml(html, currentUrl);
    if (!extracted) return null;
    const safeImg = await isSafePublicUrl(extracted.url);
    if (!safeImg) return null;
    return { url: safeImg.href, alt: extracted.alt };
  } catch {
    return null;
  }
}

/**
 * Writes `publish-pack.json`, `PUBLISH_PACK.md`, and `fact-check.json` into `outDir`.
 * Reusable by downstream renderers (`scripts/wechat-video.ts`) with exact final `beatTimings`.
 */
export async function writePublishPackArtifacts(
  outDir: string,
  spec: WechatVideoRenderSpec,
  opts?: WritePublishPackOptions,
): Promise<PublishPackArtifactResult> {
  const sourceItems = opts?.sourceItems
    ?? spec.stories.map((s) => ({ key: s.key, title: s.title, sourceName: s.sourceName }));
  const factCheck = spec.factCheck && !opts?.sourceItems && matchesCheckedCopy(spec, spec.factCheck)
    ? spec.factCheck
    : extractFactCheckClaims(spec, sourceItems);
  const publishPack = buildPlatformPublishPack(spec, {
    date: spec.date,
    issueNumber: spec.issueNumber,
    site: spec.site,
    ...(opts?.siteUrl ? { siteUrl: opts.siteUrl } : {}),
    ...(opts?.beatTimings ? { beatTimings: opts.beatTimings } : {}),
    stories: spec.stories,
    sourceItems,
    factCheck,
  });

  await mkdir(outDir, { recursive: true });
  const publishPackPath = path.join(outDir, "publish-pack.json");
  const publishPackMdPath = path.join(outDir, "PUBLISH_PACK.md");
  const factCheckPath = path.join(outDir, "fact-check.json");

  await Promise.all([
    writeFile(publishPackPath, JSON.stringify(publishPack, null, 2) + "\n", "utf8"),
    writeFile(publishPackMdPath, formatPublishPackMarkdown(publishPack), "utf8"),
    writeFile(factCheckPath, JSON.stringify(factCheck, null, 2) + "\n", "utf8"),
  ]);

  return { publishPackPath, publishPackMdPath, factCheckPath, publishPack, factCheck };
}

// ── Storyboard Assembly & Normalization ───────────────────────────────────────

function normalizeHashtags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of ["#AI早报", "#人工智能", ...tags]) {
    const clean = "#" + t.trim().replace(/^#+/, "").replace(/\s+/g, "");
    if (clean.length > 1 && !seen.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase());
      out.push(clean);
    }
  }
  return out.slice(0, 7);
}

function hydrateBeat(
  raw: z.infer<typeof BeatDraftSchema>,
  selectedByN: ReadonlyMap<number, StandaloneCandidate>,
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
  const highlightKeywords = raw.highlightKeywords
    .map((kw) => kw.trim())
    .filter((kw) => kw.length > 0 && raw.narrationDisplay.includes(kw))
    .slice(0, WECHAT_VIDEO_LIMITS.maxKeywords);

  const kicker = raw.type === "egg_punchline" && (raw.kicker === "今日彩蛋" || raw.kicker === "彩蛋")
    ? "今日 AI 迷惑行为"
    : raw.kicker;

  const sourceEvidence = raw.sourceEvidence
    ? {
        domain: raw.sourceEvidence.domain || hostOf(cand?.sourceUrl, siteHost),
        sourceName: raw.sourceEvidence.sourceName || cand?.sourceName || SITE.name,
        firstParty: raw.sourceEvidence.firstParty ?? cand?.firstParty ?? false,
        ...(raw.sourceEvidence.otherSources !== undefined
          ? { otherSources: raw.sourceEvidence.otherSources }
          : cand?.otherSources
            ? { otherSources: cand.otherSources }
            : {}),
        ...(raw.sourceEvidence.highlightExcerpt ? { highlightExcerpt: clip(raw.sourceEvidence.highlightExcerpt, 100) } : {}),
        ...(raw.sourceEvidence.focusBand ? { focusBand: raw.sourceEvidence.focusBand } : {}),
      }
    : undefined;

  const cta = raw.cta
    ? {
        question: raw.cta.question,
        ...(raw.cta.options ? { options: raw.cta.options } : {}),
        siteLabel: raw.cta.siteLabel || siteHost,
        footerNote: raw.cta.footerNote || `完整早报与同款每日 4K 壁纸见 ${siteHost} 邮件订阅`,
      }
    : raw.type === "closing_cta"
      ? {
          question: raw.headline || "今天哪条 AI 变化最打动你？",
          siteLabel: siteHost,
          footerNote: `完整早报与同款每日 4K 壁纸见 ${siteHost} 邮件订阅`,
        }
      : undefined;

  // Standalone closed loop renders offline on Mac mini without GPU B-roll unless plate supplies hook
  const primaryMedia = cand?.sourceMedia[0];
  const attachSourceVisual = Boolean(primaryMedia && raw.section !== "hook" && raw.section !== "closing");
  const visualKind = raw.visualIntent.kind === "source_screenshot" && !attachSourceVisual
    ? "procedural"
    : raw.visualIntent.kind;

  return {
    id: raw.id,
    section: raw.section,
    type: raw.type,
    entryKey,
    kicker,
    ...(raw.roleLabel ? { roleLabel: raw.roleLabel } : {}),
    ...(raw.headline ? { headline: raw.headline } : {}),
    ...(raw.subline ? { subline: raw.subline } : {}),
    colorMood: raw.colorMood,
    narrationDisplay: raw.narrationDisplay,
    narrationSpoken,
    pronunciationHints,
    highlightKeywords,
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
    ...(attachSourceVisual && primaryMedia ? { sourceImageUrl: primaryMedia.poster ?? primaryMedia.url } : {}),
    visualIntent: {
      kind: visualKind,
      ...(raw.visualIntent.prompt ? { prompt: raw.visualIntent.prompt } : {}),
      ...(raw.visualIntent.motionPrompt ? { motionPrompt: raw.visualIntent.motionPrompt } : {}),
      fallbackGraphic: raw.visualIntent.fallbackGraphic,
      ...(attachSourceVisual && primaryMedia
        ? {
            sourceAssetRef: {
              kind: primaryMedia.kind === "video" ? "article_video" as const : "article_media" as const,
              ref: primaryMedia.poster ?? primaryMedia.url,
              credit: cand?.sourceName ?? null,
            },
          }
        : {}),
    },
  };
}

function normalizeSelectedPlan(
  plan: z.infer<typeof PlanSchema>,
  slate: StandaloneCandidate[],
): {
  archetype: EpisodeArchetype;
  episodeThesis: string;
  bgmProfile: { genre: string; bpm: number; moodArc: string };
  selected: Array<{ cand: StandaloneCandidate; role: StoryRole; reason: string }>;
  decisions: CurationDecision[];
} {
  const byN = new Map(slate.map((c, idx) => [idx + 1, c]));
  const selected: Array<{ cand: StandaloneCandidate; role: StoryRole; reason: string }> = [];
  const usedKeys = new Set<string>();

  const roleOrder: StoryRole[] = ["lead", "co_lead", "rapid_hit", "egg"];
  for (const role of roleOrder) {
    for (const a of plan.assignments) {
      if (a.role !== role) continue;
      const cand = byN.get(a.n);
      if (!cand || usedKeys.has(cand.key)) continue;
      if (role === "egg" && cand.badNews) continue;
      if (role === "lead" && selected.some((s) => s.role === "lead")) continue;
      if (role === "co_lead" && selected.some((s) => s.role === "co_lead")) continue;
      if (role === "egg" && selected.some((s) => s.role === "egg")) continue;
      if (role === "rapid_hit" && selected.filter((s) => s.role === "rapid_hit").length >= 4) continue;
      usedKeys.add(cand.key);
      selected.push({ cand, role, reason: a.reason });
    }
  }

  // Ensure at least 1 lead and 2 rapid_hits if the model over-skipped
  if (!selected.some((s) => s.role === "lead") && slate[0]) {
    selected.unshift({ cand: slate[0], role: "lead", reason: "今日早报头版头条" });
    usedKeys.add(slate[0].key);
  }
  for (const c of slate) {
    if (selected.filter((s) => s.role === "rapid_hit").length >= 2) break;
    if (usedKeys.has(c.key)) continue;
    usedKeys.add(c.key);
    selected.push({ cand: c, role: "rapid_hit", reason: "当日高分重要进展" });
  }

  const assignedByKey = new Map(selected.map((s) => [s.cand.key, s]));
  const decisions: CurationDecision[] = slate.map((c, idx) => {
    const picked = assignedByKey.get(c.key);
    const rawAssign = plan.assignments.find((a) => a.n === idx + 1);
    return {
      entryKey: c.key,
      title: c.title,
      role: picked?.role ?? "skip",
      preScore: c.preScore,
      reason: picked?.reason ?? rawAssign?.reason ?? "未入选本期短视频",
    };
  });

  return {
    archetype: plan.archetype,
    episodeThesis: plan.episodeThesis,
    bgmProfile: {
      genre: "morning_observatory",
      bpm: plan.bgmProfile.bpm,
      moodArc: plan.bgmProfile.moodArc,
    },
    selected,
    decisions,
  };
}

// ── Main Orchestrator ─────────────────────────────────────────────────────────

export async function generateWechatVideoSpec(opts: GenerateSpecOptions): Promise<GenerateSpecSummary> {
  if (!DATE_RE.test(opts.date)) throw new Error(`Invalid date "${opts.date}": expected YYYY-MM-DD`);
  const baseUrl = opts.baseUrl.replace(/\/+$/, "");

  const [{ issueNumber, candidates, siteHost }, plateRes, reading] = await Promise.all([
    hydrateCandidates(baseUrl, opts.date),
    hydratePlate(baseUrl, opts.date, opts.plateOutPath),
    hydrateReading(baseUrl),
  ]);

  const slate = candidates.slice(0, 15);
  const llm = new StandaloneLlmClient(opts.provider, opts.model);

  // ── Pass 1: Showrunner & Curation Plan ──
  const leadHint = slate.find((c) => c.isDailyLead);
  const planUser = [
    `日期：${opts.date}（${monthDay(opts.date)}，第 ${issueNumber} 期）`,
    leadHint ? `说明：本期邮件日报头版头条为「${leadHint.title}」，供选题参考。优先选择有真实利害、能替观众表达态度的头条，不必照搬邮件排序（标注【坏消息/禁彩蛋】的条目绝不能作为彩蛋）。` : "",
    `今日全部候选条目（共 ${slate.length} 条）：`,
    "",
    ...slate.map((c, idx) =>
      [
        `${idx + 1}. ${c.title}`,
        `   [预评分=${c.preScore} | 栏目=${c.section}${c.isDailyLead ? " | 邮件头版头条" : ""}${c.firstParty ? " | 一手官方" : ""}${c.hotRank ? ` | 热榜#${c.hotRank}` : ""}${c.otherSources ? ` | 另有${c.otherSources}家信源` : ""}${c.badNews ? " | 【坏消息/禁彩蛋】" : ""}]`,
        `   摘要：${c.body}`,
        c.followUpNote ? `   跟进：${c.followUpNote}` : "",
      ].filter(Boolean).join("\n"),
    ),
  ].filter(Boolean).join("\n");

  const rawPlan = await llm.callJson(
    "Pass 1 (Showrunner Plan)",
    promptText("wechat-video-plan", { editorHeadings: "（还没有）" }),
    planUser,
    PlanSchema,
    { temperature: 0.4, maxTokens: 1600 },
  );
  const plan = normalizeSelectedPlan(rawPlan, slate);

  // Harvest primary article hero visuals (`og:image` / `twitter:image`) concurrently for selected stories
  let harvestedSourceImages = 0;
  await Promise.all(
    plan.selected.map(async ({ cand }) => {
      if (cand.sourceMedia.length > 0) return;
      if (!cand.sourceUrl || hostOf(cand.sourceUrl, siteHost) === siteHost) return;
      const harvested = await harvestArticleOgImage(cand.sourceUrl, { timeoutMs: 5_000 });
      if (!harvested) return;
      cand.sourceMedia.push({
        kind: "image",
        url: harvested.url,
        alt: harvested.alt,
      });
      harvestedSourceImages++;
    }),
  );

  const selectedByN = new Map(plan.selected.map((s, idx) => [idx + 1, s.cand]));
  const selectedByKey = new Map(plan.selected.map((s) => [s.cand.key, s.cand]));
  const leadKey = plan.selected[0]!.cand.key;

  // ── Pass 2: Director & Storyboard Scriptwriter ──
  const boardUser = [
    `日期：${opts.date}（${monthDay(opts.date)}，第 ${issueNumber} 期）｜站点：${siteHost}`,
    `视觉风格：editorial_plate（与今日邮件日报及每日画刊同源的浅色晨报杂志风；封面与冷开场已自带今日 4K 画刊插画，全片其他 beat 优先用 procedural 信息动效卡并填齐对应结构化字段 metric/comparison/sourceEvidence/quote/cta，轮换 sfxCue，杜绝空白卡片）。`,
    `节奏硬指标：全片紧节奏 60–80 秒（约 240–330 字，绝不超 95 秒）；开场 hook 按数字和缩写展开后的实际读音控制在 12–15 个音节（≤ 3.5 秒读完）。先讲观众的切身利害和鲜明判断，下一拍再报新闻证据，严禁寒暄或“今天来看看AI新闻”类套话。`,
    `节目结构：${plan.archetype}`,
    `本期核心主线：${plan.episodeThesis}`,
    `配乐气质：morning_observatory (${plan.bgmProfile.bpm} BPM, ${plan.bgmProfile.moodArc})`,
    `出刊节奏：${EDITION_WHEN.daily}（北京时间）；closing_cta 口播以头条里的真实两难或反例征集收尾，不念网址和固定告别词；cta.footerNote 与 pinnedComment 简洁邀请「完整早报与同款每日 4K 壁纸见 ${siteHost} 邮件订阅」。`,
    "硬性自检提醒：所有数字、百分比、英文专有名词与引语必须严格出自对应条目证据，绝不补造原文未出现的英文缩写（如原文写词错误率则写词错误率，不要自造 WER）；中英文/数字间加自然空格，方便字幕切分；egg_punchline 的 kicker 绝不写「今日彩蛋」。",
    "",
    `入选条目完整资料（共 ${plan.selected.length} 条，严格只写这些条目并依据下方证据）：`,
    "",
    ...plan.selected.map((s, idx) =>
      [
        `=== 条目 ${idx + 1} ｜ 角色：${s.role} ｜ 入选理由：${s.reason} ===`,
        `标题：${s.cand.title}`,
        s.cand.originalTitle ? `原标题：${s.cand.originalTitle}` : "",
        `来源：${s.cand.sourceName}${s.cand.firstParty ? " · 一手官方" : ""}${s.cand.otherSources ? ` · 另有 ${s.cand.otherSources} 家信源报道` : ""}${s.cand.hotRank ? ` · 热榜 #${s.cand.hotRank}` : ""}`,
        `来源域名：${hostOf(s.cand.sourceUrl, siteHost)}`,
        s.cand.sourceMedia.length > 0 ? `可用素材：已抓取原文配图（sourceMedia=${s.cand.sourceMedia.length}）` : "",
        `早报摘要：${s.cand.body}`,
        s.cand.followUpNote ? `跟进背景：${s.cand.followUpNote}` : "",
        s.cand.excerpt ? `英文原文与相关报道：${s.cand.excerpt}` : "",
      ].filter(Boolean).join("\n"),
    ),
  ].join("\n\n");

  const draft = await llm.callJson(
    "Pass 2 (Director Storyboard)",
    promptText("wechat-video-storyboard", { editorComments: "（还没有）", editorVideoSamples: "（还没有）" }),
    boardUser,
    StoryboardDraftSchema,
    { temperature: 0.6, maxTokens: 10000 },
  );

  const coverCand = draft.cover.entryN ? selectedByN.get(draft.cover.entryN) ?? null : null;
  let storyboard: WechatVideoStoryboard = {
    schemaVersion: 2,
    visualStyle: "editorial_plate",
    archetype: plan.archetype,
    episodeThesis: plan.episodeThesis,
    targetDurationSec: 70,
    bgmProfile: plan.bgmProfile,
    cover: {
      eyebrow: draft.cover.eyebrow,
      hookHeadline: draft.cover.hookHeadline,
      ...(draft.cover.headlineLines ? { headlineLines: draft.cover.headlineLines } : {}),
      ...(draft.cover.highlightWord && draft.cover.hookHeadline.includes(draft.cover.highlightWord)
        ? { highlightWord: draft.cover.highlightWord }
        : {}),
      teaserStrip: draft.cover.teaserStrip,
      entryKey: coverCand?.key ?? leadKey,
      ...(draft.cover.artPrompt ? { artPrompt: draft.cover.artPrompt } : {}),
    },
    beats: draft.beats.map((b) => hydrateBeat(b, selectedByN, leadKey, siteHost)),
    publishing: {
      debateQuestion: draft.publishing.debateQuestion,
      pinnedComment: clip(draft.publishing.pinnedComment, WECHAT_VIDEO_LIMITS.pinnedCommentMax),
      hashtags: normalizeHashtags(draft.publishing.hashtags),
      caption: clip(draft.publishing.caption, WECHAT_VIDEO_LIMITS.captionMax),
    },
    meta: {
      curationDecisions: plan.decisions,
      qualityReport: {
        overallScore: 0,
        dimensions: { hookStrength: 0, insightDensity: 0, audioNaturalness: 0, visualVariety: 0, factGrounding: 0 },
        hardViolations: [],
        warnings: [],
        repairedBeats: [],
        estimatedDurationSec: 82,
      },
      promptVersions: {
        plan: promptVersion("wechat-video-plan"),
        storyboard: promptVersion("wechat-video-storyboard"),
      },
      receiptIds: [],
    },
  };

  // Enforce <= 4 total GPU art prompts (editorial_plate uses the real daily plate for cover + hook)
  const clampArtBudget = (board: WechatVideoStoryboard): WechatVideoStoryboard => {
    let budget = board.cover.artPrompt ? 3 : 4;
    return {
      ...board,
      beats: board.beats.map((b) => {
        if (!b.visualIntent.prompt) return b;
        if (budget > 0) {
          budget--;
          return b;
        }
        return {
          ...b,
          visualIntent: {
            kind: "procedural",
            fallbackGraphic: b.visualIntent.fallbackGraphic,
            ...(b.visualIntent.sourceAssetRef ? { sourceAssetRef: b.visualIntent.sourceAssetRef } : {}),
          },
        };
      }),
    };
  };

  const episodeMeta = { date: opts.date, issueNumber, site: siteHost };
  storyboard = applyFinalSafetyGuards(clampArtBudget(storyboard), selectedByKey);
  let audit = auditStoryboard(storyboard, selectedByKey, episodeMeta);
  const repairedBeatSet = new Set<string>();
  let usedRepair = false;

  // Strip large/re-derivable media & phonetic fields before sending beats into Pass 3 repair
  const stripBeatForRepair = (b: StoryboardBeat) => {
    const { sourceImageUrl: _img, pronunciationHints: _hints, visualIntent, ...rest } = b;
    const { sourceAssetRef: _ref, ...cleanVisualIntent } = visualIntent;
    return { ...rest, visualIntent: cleanVisualIntent };
  };

  // ── Conditional Pass 3: Surgical Repair (up to 2 attempts) ──
  for (let attempt = 1; attempt <= MAX_REPAIR_ATTEMPTS; attempt++) {
    if (audit.hardViolations.length === 0 && audit.report.overallScore >= 90 && audit.report.warnings.length === 0) break;
    if (audit.hardViolations.length === 0 && audit.report.overallScore >= 88 && attempt > 1) break;

    const hasEpisodeIssue = audit.violations.some((v) => v.beatId === "episode");
    const failingBeatIds = new Set(
      audit.violations
        .map((v) => v.beatId)
        .filter((id) => id !== "cover" && id !== "publishing" && id !== "episode"),
    );
    const needsCover = audit.violations.some((v) => v.beatId === "cover");
    const needsPublishing = audit.violations.some((v) => v.beatId === "publishing");
    if (needsPublishing) {
      const closing = storyboard.beats.find((b) => b.section === "closing" || b.type === "closing_cta");
      if (closing) failingBeatIds.add(closing.id);
    }
    const targetBeats = (hasEpisodeIssue || failingBeatIds.size === 0)
      ? storyboard.beats
      : storyboard.beats.filter((b) => failingBeatIds.has(b.id));

    const repairPayload: Record<string, unknown> = {
      ...(needsCover ? { cover: storyboard.cover } : {}),
      beats: targetBeats.map(stripBeatForRepair),
      ...(needsPublishing ? { publishing: storyboard.publishing } : {}),
    };

    const repairUser = [
      `本期主张：${plan.episodeThesis}`,
      `修复轮次 ${attempt}/${MAX_REPAIR_ATTEMPTS} —— 请精准修复以下问题；只返回需要修改的 beat（其余合规 beat 不要回传），不要输出 sourceImageUrl 或 sourceAssetRef：`,
      ...audit.report.hardViolations.map((v) => `- [HARD 必改] ${v}`),
      ...audit.report.warnings.map((w) => `- [WARN 建议改] ${w}`),
      "",
      "待修复分镜 JSON（已省略媒体 URL 与发音提示，将由程序自动回填）：",
      JSON.stringify(repairPayload),
      "",
      "允许引用的唯一证据（按条目编号）：",
      ...plan.selected.map(
        (s, idx) => `条目 ${idx + 1} (${s.cand.key} | ${s.role}): ${s.cand.title}\n来源：${s.cand.sourceName}\n${s.cand.body}\n${s.cand.excerpt ?? ""}`,
      ),
    ].join("\n\n");

    let patch: z.infer<typeof RepairDraftSchema>;
    try {
      patch = await llm.callJson(
        `Pass 3 (Surgical Repair #${attempt})`,
        promptText("wechat-video-repair", {}),
        repairUser,
        RepairDraftSchema,
        { temperature: 0.3, maxTokens: 10000 },
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`⚠️  Pass 3 (Surgical Repair #${attempt}) failed; keeping pre-repair storyboard: ${msg.slice(0, 300)}`);
      break;
    }

    usedRepair = true;

    if (patch.cover) {
      const nextCoverCand = patch.cover.entryN ? selectedByN.get(patch.cover.entryN) ?? null : null;
      storyboard = {
        ...storyboard,
        cover: {
          ...storyboard.cover,
          eyebrow: patch.cover.eyebrow,
          hookHeadline: patch.cover.hookHeadline,
          ...(patch.cover.headlineLines ? { headlineLines: patch.cover.headlineLines } : {}),
          ...(patch.cover.highlightWord && patch.cover.hookHeadline.includes(patch.cover.highlightWord)
            ? { highlightWord: patch.cover.highlightWord }
            : { highlightWord: undefined }),
          teaserStrip: patch.cover.teaserStrip,
          entryKey: nextCoverCand?.key ?? storyboard.cover.entryKey,
          ...(patch.cover.artPrompt ? { artPrompt: patch.cover.artPrompt } : {}),
        },
      };
    }

    if (patch.beats.length > 0) {
      const patchById = new Map(patch.beats.map((b) => [b.id, b]));
      for (const id of patchById.keys()) repairedBeatSet.add(id);
      storyboard = {
        ...storyboard,
        beats: storyboard.beats.map((orig) => {
          const p = patchById.get(orig.id);
          if (!p) return orig;
          const hydrated = hydrateBeat(p, selectedByN, orig.entryKey ?? leadKey, siteHost);
          const sourceImageUrl = hydrated.sourceImageUrl ?? orig.sourceImageUrl;
          const sourceAssetRef = hydrated.visualIntent.sourceAssetRef ?? orig.visualIntent.sourceAssetRef;
          return {
            ...hydrated,
            entryKey: orig.entryKey ?? hydrated.entryKey,
            ...(sourceImageUrl ? { sourceImageUrl } : {}),
            visualIntent: {
              ...hydrated.visualIntent,
              ...(sourceAssetRef ? { sourceAssetRef } : {}),
            },
          };
        }),
      };
    }

    if (patch.publishing) {
      storyboard = {
        ...storyboard,
        publishing: {
          debateQuestion: patch.publishing.debateQuestion,
          pinnedComment: clip(patch.publishing.pinnedComment, WECHAT_VIDEO_LIMITS.pinnedCommentMax),
          hashtags: normalizeHashtags(patch.publishing.hashtags),
          caption: clip(patch.publishing.caption, WECHAT_VIDEO_LIMITS.captionMax),
        },
      };
    }

    storyboard = applyFinalSafetyGuards(clampArtBudget(storyboard), selectedByKey);
    audit = auditStoryboard(storyboard, selectedByKey, episodeMeta);
  }

  storyboard = {
    ...storyboard,
    visualStyle: "editorial_plate",
    targetDurationSec: audit.report.estimatedDurationSec,
    meta: {
      curationDecisions: plan.decisions,
      qualityReport: {
        ...audit.report,
        repairedBeats: [...repairedBeatSet],
      },
      promptVersions: {
        plan: promptVersion("wechat-video-plan"),
        storyboard: promptVersion("wechat-video-storyboard"),
        ...(usedRepair ? { repair: promptVersion("wechat-video-repair") } : {}),
      },
      receiptIds: [],
    },
  };

  const roleByKey = new Map(plan.selected.map((s) => [s.cand.key, s.role]));
  const seenKeys = new Set<string>();
  const stories: StoryRefAsset[] = [];
  for (const b of storyboard.beats) {
    if (!b.entryKey || seenKeys.has(b.entryKey)) continue;
    const cand = selectedByKey.get(b.entryKey);
    if (!cand) continue;
    seenKeys.add(b.entryKey);
    stories.push({
      key: cand.key,
      role: roleByKey.get(cand.key) ?? "lead",
      title: cand.title,
      section: cand.section,
      sourceName: cand.sourceName,
      firstParty: cand.firstParty,
      otherSources: cand.otherSources ?? 0,
      hotRank: cand.hotRank,
      heat: cand.heat,
      trend: cand.hotRank ? "up" : null,
      sourceUrl: cand.sourceUrl,
      sourceIconUrl: cand.sourceIconUrl,
      hasIllustration: false,
      illustrationOrigin: null,
      illustrationCredit: null,
      sourceMedia: cand.sourceMedia,
    });
  }

  const baseRenderSpec: WechatVideoRenderSpec = {
    ...storyboard,
    date: opts.date,
    issueNumber,
    theme: "amber",
    site: siteHost,
    stories,
    plate: plateRes.plate,
    reading,
  };

  const outDir = path.dirname(opts.outPath);
  const artifacts = await writePublishPackArtifacts(outDir, baseRenderSpec, {
    sourceItems: selectedByKey,
    siteUrl: baseUrl,
  });

  const renderSpec: WechatVideoRenderSpec = {
    ...baseRenderSpec,
    factCheck: artifacts.factCheck,
    publishPack: artifacts.publishPack,
  };

  await mkdir(outDir, { recursive: true });
  await writeFile(opts.outPath, JSON.stringify(renderSpec, null, 2) + "\n", "utf8");

  return {
    date: opts.date,
    issueNumber,
    providerUsed: llm.provider,
    modelUsed: llm.model,
    outPath: opts.outPath,
    plateOutPath: plateRes.plateOutPath,
    plateUrl: plateRes.plateUrl,
    publishPackPath: artifacts.publishPackPath,
    publishPackMdPath: artifacts.publishPackMdPath,
    factCheckPath: artifacts.factCheckPath,
    harvestedSourceImages,
    factCheckRedFlags: artifacts.factCheck.needsReviewCount,
    qualityScore: renderSpec.meta.qualityReport.overallScore,
    hardViolations: renderSpec.meta.qualityReport.hardViolations,
    warnings: renderSpec.meta.qualityReport.warnings,
    beatCount: renderSpec.beats.length,
    estimatedDurationSec: renderSpec.meta.qualityReport.estimatedDurationSec,
    selectedTitles: plan.selected.map((s) => ({ role: s.role, title: s.cand.title })),
  };
}

// ── CLI Entrypoint ────────────────────────────────────────────────────────────

function parseArgs(argv: string[]): GenerateSpecOptions {
  let date = beijingDate(Date.now());
  let baseUrl = process.env.WECHAT_VIDEO_BASE_URL?.trim() || process.env.SITE_URL?.trim() || SITE.defaultUrl;
  let outPath = "";
  let plateOutPath: string | undefined;
  let provider: SpecProviderMode = "auto";
  let model: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--help" || a === "-h") {
      console.log(
        `Usage: node --env-file-if-exists=.env scripts/wechat-video-generate-spec.ts [YYYY-MM-DD]\n` +
          `  [--base https://e-acc.ai] [--out <spec.json>] [--plate-out <plate.jpg>]\n` +
          `  [--provider auto|agy|http] [--model <name>]`,
      );
      process.exit(0);
    } else if (a === "--base" && argv[i + 1]) {
      baseUrl = argv[++i]!;
    } else if (a === "--out" && argv[i + 1]) {
      outPath = path.resolve(argv[++i]!);
    } else if (a === "--plate-out" && argv[i + 1]) {
      plateOutPath = path.resolve(argv[++i]!);
    } else if (a === "--provider" && argv[i + 1]) {
      const p = argv[++i]!;
      if (p !== "auto" && p !== "agy" && p !== "http") {
        throw new Error(`Invalid --provider "${p}": expected auto | agy | http`);
      }
      provider = p;
    } else if (a === "--model" && argv[i + 1]) {
      model = argv[++i]!;
    } else if (!a.startsWith("-") && DATE_RE.test(a)) {
      date = a;
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }

  if (!outPath) outPath = path.join(tmpdir(), `eacc-render-spec-${date}.json`);
  return { date, baseUrl, outPath, ...(plateOutPath ? { plateOutPath } : {}), provider, ...(model ? { model } : {}) };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  const summary = await generateWechatVideoSpec(opts);
  console.log(JSON.stringify(summary, null, 2));
}
