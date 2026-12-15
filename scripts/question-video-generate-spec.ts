// Standalone, zero-DB storyboard generator for the 视频号 series 「AI 一问」: one episode answers one question
// about one news item. Hydrates the live public daily report, hot topics and the 4K daily edition plate +
// WCAG-AA palette, then plans, writes and audits the episode (`question-video-plan` ->
// `question-video-storyboard` -> audit -> `question-video-repair`, up to 2 attempts) via `agy` CLI or an
// OpenAI-compatible HTTP endpoint. Fetching the news and calling the model are shared with the daily news
// video's generator (scripts/wechat-video-generate-spec.ts); what an episode is, is not.
//
// Usage:
//   npm run question-video:spec -- [YYYY-MM-DD]
//     [--base https://e-acc.ai] [--out <spec.json>] [--plate-out <plate.jpg>]
//     [--provider auto|agy|http] [--model <name>]
// Without --out the storyboard goes to ~/Movies/e-acc-yiwen/<date>/render-spec.json, where
// `npm run question-video -- <date>` looks for it.
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { beijingDate } from "@aihot/contracts/time";
import {
  type FactCheckReport,
  type PlatformPublishPack,
  type StoryMediaAsset,
  type StoryRefAsset,
  type StoryRole,
  type WechatVideoRenderSpec,
  type WechatVideoStoryboard,
} from "@aihot/contracts/question-video";
import { SITE } from "@aihot/site";
import { promptText, promptVersion } from "../packages/backend/src/editorial/prompts.ts";
import {
  buildPlatformPublishPack,
  extractFactCheckClaims,
  matchesCheckedCopy,
  formatPublishPackMarkdown,
  isBadNewsEntry,
  type FactCheckSourceItem,
  type PublishPackBeatTiming,
} from "../packages/backend/src/newsletter/question-video-audit.ts";
import {
  applyRepair,
  assembleStoryboard,
  normalizePlan,
  PlanSchema,
  repairBrief,
  RepairDraftSchema,
  sealStoryboard,
  spineBrief,
  StoryboardDraftSchema,
  type DraftCandidate,
} from "../packages/backend/src/newsletter/question-video-draft.ts";
import {
  extractJsonObject,
  fetchJsonOrNull,
  fetchText,
  harvestArticleOgImage,
  hydratePlate,
  resolveAgyBin,
  resolveHttpConfig,
  runAgyRaw,
  runHttpRaw,
  type HttpLlmConfig,
} from "./wechat-video-generate-spec.ts";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_AGY_MODEL = "gemini-4-hydrogen-medium";
const DEFAULT_HTTP_MODEL = "deepseek-flash";
const MAX_REPAIR_ATTEMPTS = 2;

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
  question: string;
  takeaway: string;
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

interface StandaloneCandidate extends DraftCandidate {
  section: string;
  sourceUrl: string;
  sourceIconUrl: string | null;
  hotRank: number | null;
  heat: number | null;
  isDailyLead: boolean;
}

/** What the public item page adds to a daily's one-paragraph summary. */
interface SiteItemDetail {
  body?: { zh?: string | null } | null;
  x?: { text?: string | null } | null;
  story?: { digest?: string | null } | null;
  fact?: { subject?: string | null; action?: string | null; object?: string | null; quote?: string | null } | null;
}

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

// ── Standalone Zero-Codex LLM Providers (`agy` CLI & OpenAI-Compatible HTTP) ──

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


/**
 * Writes `publish-pack.json`, `PUBLISH_PACK.md`, and `fact-check.json` into `outDir`.
 * Reusable by the renderer (`scripts/question-video.ts`) with exact final `beatTimings`.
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

// ── Evidence for the chosen news item ─────────────────────────────────────────

const ITEM_TEXT_MAX = 1500;

/**
 * A daily's entry is one paragraph, which is enough to choose a topic and too little to explain one.
 * The item's own public page carries its text, its event digest and its structured fact.
 */
async function readItemPage(baseUrl: string, cand: StandaloneCandidate): Promise<void> {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(cand.key) || cand.key.startsWith("item-")) return;
  const detail = await fetchJsonOrNull<SiteItemDetail>(`${baseUrl}/api/site/items/${cand.key}?lang=zh`);
  if (!detail) return;
  const text = (detail.body?.zh ?? "").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim()
    || (detail.x?.text ?? "").replace(/\s+/g, " ").trim();
  if (text) cand.excerpt = [clip(text, ITEM_TEXT_MAX), cand.excerpt ?? ""].filter(Boolean).join("\n");
  if (detail.story?.digest) cand.storyDigest = detail.story.digest;
  const fact = [detail.fact?.subject, detail.fact?.action, detail.fact?.object].filter(Boolean);
  if (fact.length) cand.factSummary = fact.join(" · ");
  if (detail.fact?.quote) cand.evidenceQuote = detail.fact.quote;
}

function formatDossier(cand: StandaloneCandidate, n: number, role: StoryRole, reason: string, siteHost: string): string {
  return [
    `=== 条目 ${n}（entryN=${n}）｜${role === "lead" ? "本期要讲的新闻" : "旁证，只在需要时用一两拍"}｜${reason} ===`,
    `标题：${cand.title}`,
    cand.originalTitle ? `原标题：${cand.originalTitle}` : "",
    `来源：${cand.sourceName}${cand.firstParty ? "（一手官方）" : ""}${cand.otherSources ? ` · 另有 ${cand.otherSources} 家信源报道` : ""}（${hostOf(cand.sourceUrl, siteHost)}）`,
    cand.followUpNote ? `跟进背景：${cand.followUpNote}` : "",
    `早报摘要：${cand.body}`,
    cand.storyDigest ? `多源事件综述：${clip(cand.storyDigest, 500)}` : "",
    cand.factSummary ? `结构化事实：${cand.factSummary}` : "",
    cand.evidenceQuote ? `原文关键句：${cand.evidenceQuote}` : "",
    cand.excerpt ? `原文节选与相关报道：${cand.excerpt}` : "",
    `可用素材：${cand.sourceMedia.length ? `原文配图 ${cand.sourceMedia.length} 张` : "无现成图片"}`,
    cand.badNews ? "【坏消息】此条涉及事故、安全、诉讼、裁员或伤害：平实克制地讲事实和机制，不调侃当事人。" : "",
  ].filter(Boolean).join("\n");
}

// ── Main Orchestrator ─────────────────────────────────────────────────────────

export async function generateWechatVideoSpec(opts: GenerateSpecOptions): Promise<GenerateSpecSummary> {
  if (!DATE_RE.test(opts.date)) throw new Error(`Invalid date "${opts.date}": expected YYYY-MM-DD`);
  const baseUrl = opts.baseUrl.replace(/\/+$/, "");

  const [{ issueNumber, candidates, siteHost }, plateRes] = await Promise.all([
    hydrateCandidates(baseUrl, opts.date),
    hydratePlate(baseUrl, opts.date, opts.plateOutPath),
  ]);

  const slate = candidates.slice(0, 15);
  const llm = new StandaloneLlmClient(opts.provider, opts.model);

  // ── Pass 1: the news item and the episode's spine ──
  const planUser = [
    `日期：${opts.date}（${monthDay(opts.date)}）`,
    `今日全部候选条目（共 ${slate.length} 条）：`,
    "",
    ...slate.map((c, idx) =>
      [
        `${idx + 1}. ${c.title}`,
        `   [预评分=${c.preScore} | 栏目=${c.section}${c.isDailyLead ? " | 邮件头条" : ""}${c.firstParty ? " | 一手官方" : ""}${c.hotRank ? ` | 热榜#${c.hotRank}` : ""}${c.otherSources ? ` | 另有${c.otherSources}家信源` : ""}${c.badNews ? " | 【坏消息】" : ""}]`,
        `   摘要：${c.body}`,
        c.followUpNote ? `   跟进：${c.followUpNote}` : "",
      ].filter(Boolean).join("\n"),
    ),
  ].join("\n");

  const plan = normalizePlan(
    await llm.callJson(
      "Pass 1 (plan)",
      promptText("question-video-plan"),
      planUser,
      PlanSchema,
      { temperature: 0.4, maxTokens: 1600 },
    ),
    slate,
  );

  // The chosen items' own pages for evidence, and their primary pictures (`og:image` / `twitter:image`).
  let harvestedSourceImages = 0;
  await Promise.all(
    plan.selected.map(async ({ candidate }) => {
      await readItemPage(baseUrl, candidate);
      if (candidate.sourceMedia.length > 0) return;
      if (!candidate.sourceUrl || hostOf(candidate.sourceUrl, siteHost) === siteHost) return;
      const harvested = await harvestArticleOgImage(candidate.sourceUrl, { timeoutMs: 5_000 });
      if (!harvested) return;
      candidate.sourceMedia.push({ kind: "image", url: harvested.url, alt: harvested.alt });
      harvestedSourceImages++;
    }),
  );
  const selectedByKey = new Map(plan.selected.map((sel) => [sel.candidate.key, sel.candidate]));

  // ── Pass 2: the beats that carry it ──
  const boardUser = [
    `日期：${opts.date}（${monthDay(opts.date)}）｜站点：${siteHost}`,
    "",
    "选题编辑定下的四句话（全片围着它们写，不要改题）：",
    spineBrief(plan),
    "",
    "新闻材料（只依据这些写）：",
    "",
    plan.selected.map((sel, idx) => formatDossier(sel.candidate, idx + 1, sel.role, sel.reason, siteHost)).join("\n\n"),
  ].join("\n");

  const draft = await llm.callJson(
    "Pass 2 (storyboard)",
    promptText("question-video-storyboard"),
    boardUser,
    StoryboardDraftSchema,
    { temperature: 0.6, maxTokens: 10000 },
  );

  const episode = { date: opts.date, issueNumber, site: siteHost };
  let promptVersions: WechatVideoStoryboard["meta"]["promptVersions"] = {
    plan: promptVersion("question-video-plan"),
    storyboard: promptVersion("question-video-storyboard"),
  };
  const repairedBeatSet = new Set<string>();
  let { storyboard, audit } = sealStoryboard(
    assembleStoryboard({ plan, draft, siteHost, promptVersions }),
    plan,
    episode,
    { repairedBeats: [], promptVersions },
  );

  // ── Pass 3: rewrite what the audit found (up to 2 attempts) ──
  for (let attempt = 1; attempt <= MAX_REPAIR_ATTEMPTS; attempt++) {
    const repair = repairBrief(storyboard, audit, plan);
    if (!repair) break;
    let patch;
    try {
      patch = await llm.callJson(
        `Pass 3 (repair #${attempt})`,
        promptText("question-video-repair"),
        repair.user,
        RepairDraftSchema,
        { temperature: 0.3, maxTokens: 10000 },
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`⚠️  Pass 3 (repair #${attempt}) failed; keeping the storyboard as it is: ${msg.slice(0, 300)}`);
      break;
    }
    const patched = applyRepair(storyboard, patch, plan, siteHost, repair.wholeEpisode);
    for (const id of patched.repairedBeats) repairedBeatSet.add(id);
    promptVersions = { ...promptVersions, repair: promptVersion("question-video-repair") };
    ({ storyboard, audit } = sealStoryboard(patched.storyboard, plan, episode, {
      repairedBeats: [...repairedBeatSet],
      promptVersions,
    }));
  }

  const roleByKey = new Map(plan.selected.map((sel) => [sel.candidate.key, sel.role]));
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
    question: renderSpec.question,
    takeaway: renderSpec.takeaway,
    selectedTitles: plan.selected.map((sel) => ({ role: sel.role, title: sel.candidate.title })),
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
        `Usage: npm run question-video:spec -- [YYYY-MM-DD]\n` +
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

  if (!outPath) outPath = path.join(homedir(), "Movies", "e-acc-yiwen", date, "render-spec.json");
  return { date, baseUrl, outPath, ...(plateOutPath ? { plateOutPath } : {}), provider, ...(model ? { model } : {}) };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  const summary = await generateWechatVideoSpec(opts);
  console.log(JSON.stringify(summary, null, 2));
}
