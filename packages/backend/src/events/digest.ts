// Story digest: rewritten incrementally as reports arrive; contradictions with earlier reporting are
// stated explicitly. Latest progress is bound to a current public report, not generated independently.
import { z } from "zod";
import { modelRoute } from "../editorial/models.ts";
import { looksEnglish, looksZh } from "../editorial/writing.ts";
import { sql } from "../db.ts";
import { chatJson } from "../providers/llm.ts";
import { completeReceipt } from "../providers/receipts.ts";
import { digestFactEvidence, digestInputsHash, digestReports, type DigestReport } from "../publication/story-evidence.ts";
import { promptText, promptVersion } from "../editorial/prompts.ts";

export const DIGEST_PROMPT_VERSION = promptVersion("story-digest");

export function storyDigestLanguage(story: { origin: string; editorial_language: "en" | "zh" }): "en" | "zh" {
  return story.origin === "manual" ? story.editorial_language : "en";
}

/** The digest prompt of a story's editorial language (a hand-made story may keep its Chinese edition). */
export const digestPromptName = (language: "en" | "zh") => (language === "en" ? "story-digest" : "story-digest-zh");

export const DIGEST_SYSTEM = promptText("story-digest");

export const DigestSchema = z.object({
  title: z.string().max(200).catch(""),
  digest: z.string().min(10).max(4000),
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
export const DIGEST_SAMPLING = { temperature: 0.3, maxTokens: 2000 };

/** Bounds for optional article body-text excerpts passed to the digest model (never part of inputs_hash). */
const EXCERPT_MAX_REPORTS = 5;
const EXCERPT_MAX_CHARS = 2200;
const EXCERPT_TOTAL_CHARS = 8000;

/** Bounded body-text excerpts for recent reports so single-source and summary-only items can synthesize concrete details. */
export async function digestBodyExcerpts(db: typeof sql, articleIds: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(articleIds)];
  if (unique.length === 0) return new Map();
  const rows = await db<{ id: string; body_excerpt: string | null }[]>`
    SELECT id, left(btrim(body_text), ${EXCERPT_MAX_CHARS + 200}) AS body_excerpt
    FROM articles
    WHERE id = ANY(${unique}::text[]) AND body_status = 'ok' AND body_text IS NOT NULL AND btrim(body_text) <> ''`;
  const out = new Map<string, string>();
  for (const row of rows) {
    const normalized = row.body_excerpt?.replace(/\s+/g, " ").trim() ?? "";
    if (normalized) out.set(row.id, normalized.slice(0, EXCERPT_MAX_CHARS));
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
    for (const r of [...recent.slice(-EXCERPT_MAX_REPORTS)].reverse()) {
      if (remaining <= 200) break;
      const raw = opts.bodyExcerpts.get(r.id)?.replace(/\s+/g, " ").trim();
      if (!raw || raw.length <= (r.summary?.length ?? 0) + 80) continue;
      const chunk = raw.slice(0, Math.min(EXCERPT_MAX_CHARS, remaining));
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
  const [last] = await sql<{ article_ids: string[]; inputs_hash: string | null; digest: string; receipt_id: number | null }[]>`
    SELECT article_ids, inputs_hash, digest, receipt_id FROM story_digests WHERE story_id = ${storyId} ORDER BY version DESC LIMIT 1`;
  const sameReports = !!last && JSON.stringify([...last.article_ids].sort()) === JSON.stringify(ids);
  if (!opts.rewrite && sameReports && story.digest !== null && last!.inputs_hash === inputsHash) return { updated: false };
  // Same reports, different content: an editor corrected one. A report gone from the story (withdrawn,
  // or regrouped elsewhere) likewise. Rewrite from the reports as they are now, without the previous
  // digest, so a corrected or withdrawn fact does not survive as "earlier reports said".
  const dropped = !!last && last.article_ids.some((id) => !ids.includes(id));
  const corrected = opts.rewrite === true || sameReports || dropped;
  const bodyExcerpts = await digestBodyExcerpts(sql, reports.slice(-EXCERPT_MAX_REPORTS).map((r) => r.id));
  const user = buildStoryDigestInput(story, reports, { corrected, knownArticleIds: last?.article_ids, bodyExcerpts });
  const latest = reports[reports.length - 1]!.title;
  // A withdrawal clears the public projection but retains its history. Restoring exactly the same
  // evidence reuses that digest through the normal version/input checks, without another model call.
  const res = !opts.rewrite && last?.inputs_hash === inputsHash ? { data: { title: "", digest: last.digest }, receiptId: last.receipt_id } : await chatJson({
    ...(await modelRoute("digest")), purpose: "story_digest", subject: `story:${storyId}@${ids.length}`, promptVersion: digestVersion,
    system: language === "en" ? DIGEST_SYSTEM : promptText(digestPromptName(language)), user, schema: digestSchemaFor(language, story.origin), ...DIGEST_SAMPLING,
  });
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
    await tx`INSERT INTO story_digests (story_id, version, digest, latest, receipt_id, article_ids, inputs_hash)
             VALUES (${storyId}, ${version}, ${res.data.digest}, ${latest}, ${res.receiptId}, ${ids}, ${inputsHash})`;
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
