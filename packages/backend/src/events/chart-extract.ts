// Vision-based extraction of factual numbers, benchmark scores, and tables from an article's chart images.
// Results are cached once per (promptVersion, imageUrls) on articles.chart_notes so story updates, merges,
// and offline digest evaluations reuse them with zero repeat vision calls. Only pure factual data is stored;
// third-party images themselves are never republished on summary-mode pages.
import { z } from "zod";
import { config } from "../config.ts";
import { sql } from "../db.ts";
import { modelRoute, modelSupportsVision } from "../editorial/models.ts";
import { promptText, promptVersion } from "../editorial/prompts.ts";
import { sha256, stableJson } from "../lib/ids.ts";
import { logError } from "../lib/log-error.ts";
import { produceImage, rasterImage, SVG_PASSTHROUGH_MAX_BYTES } from "../media/images.ts";
import { chatJson, MODELS, type ContentPart } from "../providers/llm.ts";
import { completeReceipt } from "../providers/receipts.ts";
import type { DigestReport } from "../publication/story-evidence.ts";

export const CHART_EXTRACT_PROMPT_VERSION = promptVersion("chart-extract");
const CHART_EXTRACT_SYSTEM = promptText("chart-extract");

const MAX_IMAGES_PER_ARTICLE = 4;
const MAX_ARTICLES_PER_STORY = 2;
const MAX_NOTES_CHARS = 2200;

const CHART_HINT_URL = /bench|table|chart|graph|plot|fig(?:ure)?\d*|eval|perf|score|result|metric|speed|latency|compare|pricing|cost|spec|param|arch|diagram|ablation/i;
const SKIP_NON_CHART_URL = /avatar|logo|icon|favicon|badge|emoji|profile_images|sprite|tracking|pixel/i;

export interface CachedChartNotes {
  hash: string;
  extractedAt: string;
  notes: string | null;
}

interface MediaCandidate {
  kind?: unknown;
  url?: unknown;
  width?: unknown;
  height?: unknown;
}

const ChartFigureSchema = z.object({
  title: z.string().trim().min(1).max(120),
  kind: z.enum(["benchmark", "metrics", "table", "chart"]).catch("chart"),
  unit: z.string().trim().max(24).nullable().optional().catch(null),
  lowerIsBetter: z.boolean().optional().catch(false),
  note: z.string().trim().max(180).nullable().optional().catch(null),
  markdown: z.string().trim().min(1).max(1400),
});

export const ChartExtractSchema = z.object({
  figures: z.array(ChartFigureSchema.catch(null as never)).max(8)
    .transform((arr) => arr.filter((f): f is z.infer<typeof ChartFigureSchema> => f !== null)),
});

export type ChartFigure = z.infer<typeof ChartFigureSchema>;

/** Picks up to 4 chart-likely raster image URLs from an article's own and X-post media. */
export function selectChartCandidateImages(article: {
  media?: unknown;
  x_post?: { media?: unknown; quoted?: { media?: unknown } } | null;
}): string[] {
  const lists = [
    Array.isArray(article.media) ? article.media : [],
    Array.isArray(article.x_post?.media) ? article.x_post!.media : [],
    Array.isArray(article.x_post?.quoted?.media) ? article.x_post!.quoted!.media : [],
  ];
  const seen = new Set<string>();
  const scored: Array<{ url: string; priority: number; order: number }> = [];
  let order = 0;
  for (const list of lists) {
    for (const raw of list as MediaCandidate[]) {
      if (!raw || raw.kind !== "image" || typeof raw.url !== "string") continue;
      const url = raw.url.trim();
      if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
      const w = typeof raw.width === "number" && Number.isFinite(raw.width) ? raw.width : null;
      const h = typeof raw.height === "number" && Number.isFinite(raw.height) ? raw.height : null;
      if (w !== null && h !== null && (w < 200 || h < 140 || Math.max(w, h) < 280)) continue;
      const hasChartHint = CHART_HINT_URL.test(url);
      if (SKIP_NON_CHART_URL.test(url) && !hasChartHint) continue;
      seen.add(url);
      scored.push({ url, priority: hasChartHint ? 0 : 1, order: order++ });
    }
  }
  scored.sort((a, b) => a.priority - b.priority || a.order - b.order);
  return scored.slice(0, MAX_IMAGES_PER_ARTICLE).map((entry) => entry.url);
}

/** Deterministic cache key tying cached notes to both prompt wording and the exact candidate image set. */
export function chartNotesHash(urls: string[]): string {
  return sha256(stableJson([CHART_EXTRACT_PROMPT_VERSION, urls]));
}

/** Formats extracted quantitative figures into a bounded plain-text block for digest synthesis. */
export function formatChartNotes(figures: ChartFigure[]): string | null {
  if (!figures.length) return null;
  const blocks: string[] = [];
  let remaining = MAX_NOTES_CHARS;
  for (const fig of figures.slice(0, 6)) {
    const meta = [
      fig.kind,
      fig.unit ? `unit: ${fig.unit}` : null,
      fig.lowerIsBetter ? "lower is better" : null,
      fig.note || null,
    ].filter(Boolean).join("; ");
    const block = `[${fig.title}]${meta ? ` (${meta})` : ""}\n${fig.markdown.trim()}`;
    if (block.length > remaining) {
      if (!blocks.length && remaining > 120) blocks.push(block.slice(0, remaining));
      break;
    }
    blocks.push(block);
    remaining -= block.length + 2;
  }
  return blocks.length ? blocks.join("\n\n") : null;
}

async function loadImageParts(urls: string[]): Promise<ContentPart[]> {
  const parts: ContentPart[] = [];
  for (const url of urls) {
    try {
      let { body, type } = await produceImage(url, "full");
      if (type === "image/svg+xml" && body.length > SVG_PASSTHROUGH_MAX_BYTES) {
        ({ body, type } = await rasterImage(body, type, "full"));
      }
      if (/^image\/(jpeg|png|webp)$/.test(type)) {
        parts.push({ type: "image_url", image_url: { url: `data:${type};base64,${body.toString("base64")}` } });
      }
    } catch {
      // One unreachable image should not block inspecting the remaining charts on the article.
    }
  }
  return parts;
}

/**
 * Extracts and caches quantitative chart data for one article when its candidate images have not been read
 * at the current prompt version. Returns the cached or newly extracted notes (null when images carry no data).
 */
export async function extractArticleCharts(article: {
  id: string;
  title: string;
  sourceName?: string;
  media?: unknown;
  x_post?: { media?: unknown; quoted?: { media?: unknown } } | null;
  chart_notes?: CachedChartNotes | null;
}): Promise<string | null> {
  const urls = selectChartCandidateImages(article);
  if (!urls.length) return null;
  const hash = chartNotesHash(urls);
  if (article.chart_notes?.hash === hash) return article.chart_notes.notes ?? null;

  const route = await modelRoute("chartExtract");
  if (!modelSupportsVision(route.model)) return null;
  if (MODELS[route.model]?.transport === "agy" && !config.agyBin) return null;

  const imageParts = await loadImageParts(urls);
  if (!imageParts.length) return null;

  const promptTextBody = [
    `Article title: ${article.title}`,
    article.sourceName ? `Source: ${article.sourceName}` : null,
    `Attached images: ${imageParts.length}. Extract any printed benchmark scores, numeric metrics, or specification tables.`,
  ].filter(Boolean).join("\n");

  const res = await chatJson({
    ...route,
    purpose: "extract_chart_facts",
    subject: `article:${article.id}:charts@${hash.slice(0, 12)}`,
    promptVersion: CHART_EXTRACT_PROMPT_VERSION,
    system: CHART_EXTRACT_SYSTEM,
    user: [{ type: "text", text: promptTextBody }, ...imageParts],
    schema: ChartExtractSchema,
    temperature: 0.1,
    maxTokens: 2000,
    timeoutMs: 90_000,
  });

  const notes = formatChartNotes(res.data.figures);
  const payload: CachedChartNotes = { hash, extractedAt: new Date().toISOString(), notes };
  await sql.begin(async (tx) => {
    await tx`UPDATE articles SET chart_notes = ${tx.json(payload as never)} WHERE id = ${article.id}`;
    await completeReceipt(tx, res.receiptId);
  });
  return notes;
}

/**
 * Ensures chart-derived factual notes exist for up to 2 prioritized image-bearing reports in a selected
 * story before digest synthesis. Never throws: transient vision or image-fetch errors are logged and skipped
 * without poisoning the cache so a later digest run can retry.
 */
export async function ensureStoryChartNotes(storyId: number, reports: Omit<DigestReport, "story_id">[]): Promise<void> {
  if (!config.modelCallsEnabled || !reports.length) return;
  const route = await modelRoute("chartExtract");
  if (!modelSupportsVision(route.model)) return;
  if (MODELS[route.model]?.transport === "agy" && !config.agyBin) return;

  const ids = [...new Set(reports.map((r) => r.id))];
  const rows = await sql<{
    id: string;
    title: string;
    media: unknown;
    x_post: { media?: unknown; quoted?: { media?: unknown } } | null;
    chart_notes: CachedChartNotes | null;
    selected: boolean;
  }[]>`
    SELECT a.id, a.title, a.media, a.x_post, a.chart_notes, p.selected
    FROM articles a
    JOIN publications p ON p.article_id = a.id
    WHERE a.id = ANY(${ids}::text[])`;

  if (!rows.some((r) => r.selected)) return;

  const reportById = new Map(reports.map((r) => [r.id, r]));
  const candidates = rows
    .filter((r) => selectChartCandidateImages(r).length > 0)
    .sort((a, b) => {
      const ra = reportById.get(a.id);
      const rb = reportById.get(b.id);
      const fp = Number(Boolean(rb?.first_party)) - Number(Boolean(ra?.first_party));
      if (fp !== 0) return fp;
      const sel = Number(b.selected) - Number(a.selected);
      if (sel !== 0) return sel;
      return (rb?.at.getTime() ?? 0) - (ra?.at.getTime() ?? 0);
    })
    .slice(0, MAX_ARTICLES_PER_STORY)
    .filter((r) => r.chart_notes?.hash !== chartNotesHash(selectChartCandidateImages(r)));

  for (const candidate of candidates) {
    try {
      await extractArticleCharts({
        ...candidate,
        sourceName: reportById.get(candidate.id)?.source_name,
      });
    } catch (error) {
      console.warn(JSON.stringify({
        level: "warn",
        msg: "chart fact extraction skipped",
        storyId,
        articleId: candidate.id,
        err: logError(error),
      }));
    }
  }
}
