// Story digest: rewritten incrementally as reports arrive; contradictions with earlier reporting are
// stated explicitly. Latest progress is bound to a current public report, not generated independently.
import * as cheerio from "cheerio";
import { z } from "zod";
import type { StoryBenchmark, StoryBenchmarkEntry, StoryBrief, StoryMetric, StorySpecTable } from "@aihot/contracts/site";
import { modelRoute } from "../editorial/models.ts";
import { looksEnglish, looksZh } from "../editorial/writing.ts";
import { sql } from "../db.ts";
import { chatJson } from "../providers/llm.ts";
import { completeReceipt } from "../providers/receipts.ts";
import { digestFactEvidence, digestInputsHash, digestReports, type DigestReport } from "../publication/story-evidence.ts";
import { promptText, promptVersion } from "../editorial/prompts.ts";
import { ensureStoryChartNotes } from "./chart-extract.ts";

export const DIGEST_PROMPT_VERSION = promptVersion("story-digest");

export function storyDigestLanguage(story: { origin: string; editorial_language: "en" | "zh" }): "en" | "zh" {
  return story.origin === "manual" ? story.editorial_language : "en";
}

/** The digest prompt of a story's editorial language (a hand-made story may keep its Chinese edition). */
export const digestPromptName = (language: "en" | "zh") => (language === "en" ? "story-digest" : "story-digest-zh");

export const DIGEST_SYSTEM = promptText("story-digest");

const finiteNumber = z.preprocess(
  (v) => (typeof v === "string" && /^-?\d+(?:\.\d+)?$/.test(v.trim()) ? Number(v.trim()) : v),
  z.number().finite(),
);

const StoryMetricSchema = z.object({
  label: z.string().trim().min(1).max(64),
  value: z.string().trim().min(1).max(64),
  detail: z.string().trim().max(140).nullable().optional().catch(null),
});

const StoryBenchmarkEntrySchema = z.object({
  model: z.string().trim().min(1).max(80),
  value: finiteNumber,
  display: z.string().trim().max(48).nullable().optional().catch(null),
  highlight: z.boolean().optional().catch(false),
});

const StoryBenchmarkSchema = z.object({
  name: z.string().trim().min(1).max(80),
  unit: z.string().trim().max(24).nullable().optional().catch(null),
  scaleMax: finiteNumber.nullable().optional().catch(null),
  lowerIsBetter: z.boolean().optional().catch(false),
  note: z.string().trim().max(180).nullable().optional().catch(null),
  entries: z.array(StoryBenchmarkEntrySchema.catch(null as never)).max(10).transform((arr) => arr.filter((e): e is z.infer<typeof StoryBenchmarkEntrySchema> => e !== null)),
});

const StorySpecTableSchema = z.object({
  title: z.string().trim().min(1).max(80),
  columns: z.array(z.string().trim().min(1).max(48)).min(2).max(4),
  rows: z.array(z.array(z.string().trim().max(240))).min(2).max(10),
});

export const StoryBriefSchema = z.object({
  metrics: z.array(StoryMetricSchema.catch(null as never)).max(6).optional().catch(undefined),
  benchmarks: z.array(StoryBenchmarkSchema.catch(null as never)).max(8).optional().catch(undefined),
  table: StorySpecTableSchema.nullable().optional().catch(null),
});

/** Validates and cleans an optional structured story briefing; returns null when nothing concrete survives. */
export function normalizeStoryBrief(raw: unknown): StoryBrief | null {
  if (!raw || typeof raw !== "object") return null;
  const parsed = StoryBriefSchema.safeParse(raw);
  if (!parsed.success) return null;
  const metrics: StoryMetric[] = (parsed.data.metrics ?? [])
    .filter((m): m is z.infer<typeof StoryMetricSchema> => m !== null)
    .slice(0, 4)
    .map((m) => ({
      label: m.label,
      value: m.value,
      ...(m.detail ? { detail: m.detail } : {}),
    }));
  const benchmarks: StoryBenchmark[] = (parsed.data.benchmarks ?? [])
    .filter((b): b is z.infer<typeof StoryBenchmarkSchema> => b !== null && b.entries.length >= 2)
    .slice(0, 6)
    .map((b) => {
      const entries: StoryBenchmarkEntry[] = b.entries.slice(0, 6).map((e) => ({
        model: e.model,
        value: e.value,
        ...(e.display ? { display: e.display } : {}),
        ...(e.highlight ? { highlight: true } : {}),
      }));
      const scaleMax = typeof b.scaleMax === "number" && b.scaleMax > 0 ? b.scaleMax : null;
      return {
        name: b.name,
        ...(b.unit ? { unit: b.unit } : {}),
        ...(scaleMax !== null ? { scaleMax } : {}),
        ...(b.lowerIsBetter ? { lowerIsBetter: true } : {}),
        ...(b.note ? { note: b.note } : {}),
        entries,
      };
    });
  let table: StorySpecTable | null = null;
  if (parsed.data.table) {
    const colCount = parsed.data.table.columns.length;
    const rows = parsed.data.table.rows
      .map((row) => row.slice(0, colCount))
      .filter((row) => row.length === colCount && row.some((cell) => cell.length > 0))
      .slice(0, 8);
    if (rows.length >= 2) table = { title: parsed.data.table.title, columns: parsed.data.table.columns, rows };
  }
  if (!metrics.length && !benchmarks.length && !table) return null;
  return {
    ...(metrics.length ? { metrics } : {}),
    ...(benchmarks.length ? { benchmarks } : {}),
    ...(table ? { table } : {}),
  };
}

export const DigestSchema = z.object({
  title: z.string().max(200).catch(""),
  digest: z.string().min(10).max(4000),
  brief: StoryBriefSchema.nullable().optional().catch(null),
});

/** The model's answer must be in the story's language (the title of a hand-made story is not rewritten). */
export function digestSchemaFor(language: "en" | "zh", origin: string) {
  return DigestSchema.superRefine((data, ctx) => {
    const invalid = language === "en"
      ? (origin !== "manual" && !looksEnglish(data.title)) || !looksEnglish(data.digest)
      : !looksZh(data.digest);
    if (invalid) ctx.addIssue({ code: "custom", message: `story digest must use ${language}` });
  });
}

/** Sampling of every digest request. */
export const DIGEST_SAMPLING = { temperature: 0.3, maxTokens: 2800 };

/** Bounds for optional article body-text excerpts passed to the digest model (never part of inputs_hash). */
const EXCERPT_MAX_REPORTS = 5;
const EXCERPT_MAX_CHARS = 2400;
const EXCERPT_STRUCTURED_MAX_CHARS = 3400;
const EXCERPT_TOTAL_CHARS = 10000;
const TABLE_MAX_CHARS = 1200;

/** Extracts up to two compact Markdown tables from article HTML so benchmark/spec tables are not flattened. */
export function extractHtmlTables(html: string | null | undefined): string {
  if (!html || !/<table\b/i.test(html)) return "";
  const $ = cheerio.load(html, null, false);
  const blocks: string[] = [];
  let budget = TABLE_MAX_CHARS;
  $("table").each((_, el) => {
    if (blocks.length >= 2 || budget < 120) return false;
    const rows: string[][] = [];
    $(el).find("tr").each((__, tr) => {
      if (rows.length >= 12) return false;
      const cells = $(tr)
        .children("th, td")
        .map((___, cell) => $(cell).text().replace(/\s+/g, " ").replace(/\|/g, "/").trim().slice(0, 80))
        .get();
      if (cells.length >= 2 && cells.length <= 8 && cells.some(Boolean)) rows.push(cells);
    });
    if (rows.length < 2) return;
    const cols = Math.min(6, Math.max(...rows.map((r) => r.length)));
    const lines = rows.map((r) => `| ${Array.from({ length: cols }, (_, i) => r[i] ?? "").join(" | ")} |`);
    const md = [lines[0]!, `| ${Array.from({ length: cols }, () => "---").join(" | ")} |`, ...lines.slice(1)].join("\n");
    if (md.length <= budget) {
      blocks.push(md);
      budget -= md.length + 2;
    }
  });
  return blocks.join("\n\n");
}

/** Bounded body-text excerpts (plus HTML tables and vision-extracted chart facts) for recent reports. */
export async function digestBodyExcerpts(db: typeof sql, articleIds: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(articleIds)];
  if (unique.length === 0) return new Map();
  const rows = await db<{ id: string; body_excerpt: string | null; body_html: string | null; chart_notes: string | null }[]>`
    SELECT id,
      CASE WHEN body_status = 'ok' AND body_text IS NOT NULL AND btrim(body_text) <> ''
        THEN left(btrim(body_text), ${EXCERPT_MAX_CHARS + 200}) END AS body_excerpt,
      CASE WHEN body_status = 'ok' AND body_html ~* '<table' THEN left(body_html, 80000) END AS body_html,
      nullif(btrim(chart_notes->>'notes'), '') AS chart_notes
    FROM articles
    WHERE id = ANY(${unique}::text[])
      AND (
        (body_status = 'ok' AND body_text IS NOT NULL AND btrim(body_text) <> '')
        OR nullif(btrim(chart_notes->>'notes'), '') IS NOT NULL
      )`;
  const out = new Map<string, string>();
  for (const row of rows) {
    const normalized = row.body_excerpt?.replace(/\s+/g, " ").trim() ?? "";
    const tables = extractHtmlTables(row.body_html);
    const chartNotes = row.chart_notes?.trim() ?? "";
    if (!normalized && !tables && !chartNotes) continue;
    const structuredParts = [
      tables ? `原文表格：\n${tables}` : "",
      chartNotes ? `图表提取数据：\n${chartNotes}` : "",
    ].filter(Boolean);
    if (!structuredParts.length) {
      out.set(row.id, normalized.slice(0, EXCERPT_MAX_CHARS));
      continue;
    }
    const structured = structuredParts.join("\n");
    const proseBudget = Math.max(0, EXCERPT_STRUCTURED_MAX_CHARS - structured.length - 1);
    const prose = normalized && proseBudget >= 120 ? normalized.slice(0, proseBudget) : "";
    out.set(row.id, (prose ? `${structured}\n${prose}` : structured).slice(0, EXCERPT_STRUCTURED_MAX_CHARS));
  }
  return out;
}

/** Oldest first; reports from the same moment keep the order digestReports returned them in. */
export const byReportTime = (a: { at: Date }, b: { at: Date }) => a.at.getTime() - b.at.getTime();

/**
 * The digest request's input, from one story's reports in byReportTime order. The evaluation
 * (scripts/eval-story-digests.ts) sends this, the system prompt and the sampling above as they are.
 */
export function buildStoryDigestInput(
  story: { title: string; digest: string | null },
  reports: Omit<DigestReport, "story_id">[],
  opts: { corrected: boolean; knownArticleIds?: string[]; bodyExcerpts?: ReadonlyMap<string, string> },
) {
  const known = new Set(opts.knownArticleIds ?? []);
  const recent = reports.slice(-40);
  const selectedExcerpts = new Map<string, string>();
  if (opts.bodyExcerpts && opts.bodyExcerpts.size > 0) {
    let remaining = EXCERPT_TOTAL_CHARS;
    const excerptCandidates = [...recent.slice(-EXCERPT_MAX_REPORTS)].reverse().sort((a, b) => {
      const sa = opts.bodyExcerpts!.get(a.id);
      const sb = opts.bodyExcerpts!.get(b.id);
      const ha = Number(!!sa && (sa.includes("原文表格：") || sa.includes("图表提取数据：")));
      const hb = Number(!!sb && (sb.includes("原文表格：") || sb.includes("图表提取数据：")));
      return hb - ha;
    });
    for (const r of excerptCandidates) {
      if (remaining <= 200) break;
      const raw = opts.bodyExcerpts.get(r.id)?.trim();
      const hasStructured = !!raw && (raw.includes("原文表格：") || raw.includes("图表提取数据："));
      if (!raw || (!hasStructured && raw.length <= (r.summary?.length ?? 0) + 80)) continue;
      const chunk = raw.slice(0, Math.min(hasStructured ? EXCERPT_STRUCTURED_MAX_CHARS : EXCERPT_MAX_CHARS, remaining));
      selectedExcerpts.set(r.id, chunk);
      remaining -= chunk.length;
    }
  }
  const lines = recent.map((r) => {
    const excerpt = selectedExcerpts.get(r.id);
    return `${opts.corrected || known.has(r.id) ? "" : "【新】"}报道 ${r.id}｜事实 ${r.fact_id}｜${r.at.toISOString()}｜${r.source_name}${r.first_party ? "（一手）" : ""}｜${r.title}｜${r.summary ?? ""}\n事实条件与来源证据：${JSON.stringify(digestFactEvidence(r))}${excerpt ? `\n原文细节节选（供综合改写，勿照搬原段）：${excerpt}` : ""}`;
  });
  return opts.corrected
    ? `事件当前标题：${story.title}\n\n报道内容或事实证据经过更正。请只依据下面这些报道的当前内容重写综述，不要沿用以前版本的说法。\n报道（按时间）：\n${lines.join("\n")}`
    : `事件当前标题：${story.title}\n${story.digest ? `上一版综述：${story.digest}\n` : ""}\n报道（按时间，标【新】的是上一版之后的新报道）：\n${lines.join("\n")}`;
}

/**
 * A story's digest from its current reports. `rewrite` (rewriteStoryDigest) writes it again from the reports
 * as they are now with the current prompt, as after a correction: a new wording otherwise reaches a story
 * only when its reports change, so a language or prompt change alone never costs a rewrite. A saved digest
 * without the current inputs fingerprint (written before the evidence was part of it) is written again:
 * readers cannot verify it and never show it (publication/story-text.ts).
 */
export async function composeStoryDigest(storyId: number, opts: { rewrite?: boolean } = {}): Promise<{ updated: boolean; version?: number }> {
  const [story] = await sql<{ id: number; title: string; digest: string | null; version: number; origin: string; editorial_language: "en" | "zh" }[]>`
    SELECT id, title, digest, version, origin, editorial_language FROM stories WHERE id = ${storyId} AND merged_into IS NULL`;
  if (!story) return { updated: false };
  const language = storyDigestLanguage(story);
  const digestVersion = promptVersion(digestPromptName(language));
  const reports = await digestReports(sql, [storyId]);
  if (reports.length === 0) {
    const cleared = await sql`UPDATE stories SET digest = NULL, latest = NULL, digest_updated_at = NULL, updated_at = now()
      WHERE id = ${storyId} AND version = ${story.version} AND merged_into IS NULL AND (digest IS NOT NULL OR latest IS NOT NULL)`;
    return { updated: cleared.count > 0 };
  }
  reports.sort(byReportTime);
  const ids = reports.map((r) => r.id).sort();
  // What this version is written from: the reports and what they currently say (corrections included).
  const inputsHash = digestInputsHash(reports);
  const [last] = await sql<{ article_ids: string[]; inputs_hash: string | null; digest: string; brief: unknown; receipt_id: number | null }[]>`
    SELECT article_ids, inputs_hash, digest, brief, receipt_id FROM story_digests WHERE story_id = ${storyId} ORDER BY version DESC LIMIT 1`;
  const sameReports = !!last && JSON.stringify([...last.article_ids].sort()) === JSON.stringify(ids);
  if (!opts.rewrite && sameReports && story.digest !== null && last!.inputs_hash === inputsHash) return { updated: false };
  // Same reports, different content: an editor corrected one. A report gone from the story (withdrawn,
  // or regrouped elsewhere) likewise. Rewrite from the reports as they are now, without the previous
  // digest, so a corrected or withdrawn fact does not survive as "earlier reports said".
  const dropped = !!last && last.article_ids.some((id) => !ids.includes(id));
  const corrected = opts.rewrite === true || sameReports || dropped;
  const recentReports = reports.slice(-EXCERPT_MAX_REPORTS);
  const canReuse = !opts.rewrite && last?.inputs_hash === inputsHash;
  if (!canReuse) await ensureStoryChartNotes(storyId, recentReports);
  const bodyExcerpts = await digestBodyExcerpts(sql, recentReports.map((r) => r.id));
  const user = buildStoryDigestInput(story, reports, { corrected, knownArticleIds: last?.article_ids, bodyExcerpts });
  const latest = reports[reports.length - 1]!.title;
  // A withdrawal clears the public projection but retains its history. Restoring exactly the same
  // evidence reuses that digest through the normal version/input checks, without another model call.
  const res = canReuse ? { data: { title: "", digest: last.digest, brief: last.brief }, receiptId: last.receipt_id } : await chatJson({
    ...(await modelRoute("digest")), purpose: "story_digest", subject: `story:${storyId}@${ids.length}`, promptVersion: digestVersion,
    system: language === "en" ? DIGEST_SYSTEM : promptText(digestPromptName(language)), user, schema: digestSchemaFor(language, story.origin), ...DIGEST_SAMPLING,
  });
  const brief = normalizeStoryBrief(res.data.brief);
  const version = story.version + 1;
  const updated = await sql.begin(async (tx) => {
    const [current] = await tx<{ version: number; merged_into: number | null }[]>`
      SELECT version, merged_into FROM stories WHERE id = ${storyId} FOR UPDATE`;
    // Report corrections, withdrawals and membership changes do not necessarily bump the story
    // version. Compare the same input identity again after the model returns.
    if (!current || current.version !== story.version || current.merged_into !== null || digestInputsHash(await digestReports(tx, [storyId])) !== inputsHash) {
      // A paid response remains reusable even when an editor or another digest won the race.
      if (res.receiptId !== null) await completeReceipt(tx, res.receiptId);
      return false;
    }
    await tx`INSERT INTO story_digests (story_id, version, digest, brief, latest, receipt_id, article_ids, inputs_hash)
             VALUES (${storyId}, ${version}, ${res.data.digest}, ${brief ? tx.json(brief as never) : null}, ${latest}, ${res.receiptId}, ${ids}, ${inputsHash})`;
    await tx`UPDATE stories SET frame = CASE WHEN editorial_language <> ${language} AND nullif(btrim(summary),'') IS NOT NULL
                 THEN jsonb_set(coalesce(frame,'{}'::jsonb),'{summaryLanguage}',to_jsonb(coalesce(frame->>'summaryLanguage',editorial_language))) ELSE frame END,
               editorial_language = ${language}, digest = ${res.data.digest}, latest = ${latest}, digest_updated_at = now(),
               title = CASE WHEN origin = 'manual' OR ${res.data.title} = '' THEN title ELSE ${res.data.title} END,
               version = ${version}, updated_at = now()
             WHERE id = ${storyId}`;
    if (res.receiptId !== null) await completeReceipt(tx, res.receiptId);
    return true;
  });
  return updated ? { updated: true, version } : { updated: false };
}
