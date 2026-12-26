// Bidirectional adaptive selection thresholds: relax one best recent near-miss during droughts,
// tighten new candidates during surges, never overwrite static scores, already-selected rows, or manual overrides.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { getBoss, stopBoss } from "@aihot/backend/jobs/queue";
import { publishArticle } from "@aihot/backend/publication/publish";
import {
  computeAdaptiveDelta,
  effectiveSelectionThreshold,
  promoteAdaptiveCandidate,
  scoresMeetThreshold,
} from "@aihot/backend/publication/adaptive-selection";

const T = tag();
const T2_SOURCE = `adaptive-t2-${T}`;

before(async () => {
  await getBoss();
  await sql`INSERT INTO sources(id,name,kind,tier,participation_mode,next_fetch_at)
    VALUES (${T2_SOURCE},'Adaptive T2','rss','T2','editorial','2100-01-01')`;
});
after(async () => {
  await stopBoss();
  await closeDb();
});

async function seedArticle(
  name: string,
  opts: { score: number; rawScores?: [number, number]; selected: boolean; discoveredAt: Date; addsValue?: boolean; backfill?: string | null; overrideSelected?: boolean },
) {
  const { articleId } = await upsertMaterial({
    sourceId: T2_SOURCE,
    url: `https://example.org/${T}/${name}`,
    title: `${T} ${name}`,
    bodyText: "Substantive report body.",
    bodyStatus: "ok",
    via: "fetch",
    publishedAt: opts.discoveredAt,
    discoveredAt: opts.discoveredAt,
    backfill: opts.backfill ?? null,
  });
  const detail = opts.rawScores ? { scores: opts.rawScores } : {};
  await sql`INSERT INTO analyses(article_id,input_revision,origin,relevance,category,title,summary,reason,score,selected,output)
    VALUES (${articleId},1,'model','pass','ai-models',${`News ${T} ${name}`},'Summary text.','Strong reason.',${opts.score},${opts.selected},${sql.json(detail as never)})`;
  await sql`UPDATE articles SET grouping_status='complete', selection_adds_value=${opts.addsValue ?? true} WHERE id=${articleId}`;
  if (opts.overrideSelected !== undefined) {
    await sql`INSERT INTO editorial_overrides(article_id,fields,updated_by)
      VALUES (${articleId},${sql.json({ selected: opts.overrideSelected } as never)},'test')`;
  }
  await publishArticle(articleId, { now: opts.discoveredAt });
  return articleId;
}

test("pure adaptive delta, floor clamping, and half-point score rules", () => {
  assert.equal(computeAdaptiveDelta({ gapHours: null, countInWindow: 0 }), 0);
  assert.equal(computeAdaptiveDelta({ gapHours: 5, countInWindow: 3 }), 0);
  assert.equal(computeAdaptiveDelta({ gapHours: 12, countInWindow: 1 }), -4);
  assert.equal(computeAdaptiveDelta({ gapHours: 18, countInWindow: 1 }), -8);
  assert.equal(computeAdaptiveDelta({ gapHours: 24, countInWindow: 1 }), -12);
  assert.equal(computeAdaptiveDelta({ gapHours: 2, countInWindow: 16 }), 4);
  assert.equal(computeAdaptiveDelta({ gapHours: 2, countInWindow: 22 }), 8);
  // Surge takes precedence over drought if both somehow match.
  assert.equal(computeAdaptiveDelta({ gapHours: 30, countInWindow: 22 }), 8);
  assert.equal(effectiveSelectionThreshold(60, -12), 50, "never drops below understandFloor");
  assert.equal(effectiveSelectionThreshold(76, -8), 68);
  assert.equal(effectiveSelectionThreshold(96, 8), 100);
  assert.equal(scoresMeetThreshold([72, 75], 73, 73), true);
  assert.equal(scoresMeetThreshold([72, 73], 72, 73), false);
  assert.equal(scoresMeetThreshold(undefined, 73, 73), true);
});

test("drought promotes the single best eligible near-miss and resets the gap without flooding", async () => {
  const now = new Date("2026-12-26T06:00:00Z");
  const prevAt = new Date(now.getTime() - 20 * 3_600_000);
  await seedArticle("prev-selected", { score: 80, rawScores: [80, 80], selected: true, discoveredAt: prevAt });

  // Candidates within the last 24h:
  const duplicate = await seedArticle("dup-75", { score: 75, rawScores: [75, 75], selected: false, discoveredAt: new Date(now.getTime() - 2 * 3_600_000), addsValue: false });
  const rejected = await seedArticle("rej-74", { score: 74, rawScores: [74, 74], selected: false, discoveredAt: new Date(now.getTime() - 2 * 3_600_000), overrideSelected: false });
  const best = await seedArticle("best-73", { score: 73, rawScores: [72, 75], selected: false, discoveredAt: new Date(now.getTime() - 3 * 3_600_000) });
  const second = await seedArticle("second-69", { score: 69, rawScores: [69, 69], selected: false, discoveredAt: new Date(now.getTime() - 1 * 3_600_000) });

  const firstRun = await promoteAdaptiveCandidate(now);
  assert.equal(firstRun.promoted, best, "picks highest-scoring eligible non-duplicate, ignoring editor rejects");
  assert.equal(firstRun.pace.delta, -8);

  const [bestPub] = await sql`SELECT selected, adaptive_selection_delta, reason FROM publications WHERE article_id=${best}`;
  assert.equal(bestPub!.selected, true);
  assert.equal(bestPub!.adaptive_selection_delta, -8);
  assert.equal(bestPub!.reason, "Strong reason.");

  // A second run immediately after must NOT flood the runner-up into selection.
  const secondRun = await promoteAdaptiveCandidate(new Date(now.getTime() + 60_000));
  assert.equal(secondRun.promoted, null);

  // Rebuilding the promoted article keeps it selected.
  await publishArticle(best, { now: new Date(now.getTime() + 120_000) });
  const [afterRebuild] = await sql`SELECT selected, adaptive_selection_delta FROM publications WHERE article_id=${best}`;
  assert.equal(afterRebuild!.selected, true);
  assert.equal(afterRebuild!.adaptive_selection_delta, -8);

  // Audit log records the promotion cleanly.
  const [entry] = await sql`SELECT actor, action, subject FROM audit_log WHERE subject=${`article:${best}`} ORDER BY id DESC LIMIT 1`;
  assert.equal(entry!.actor, "system:adaptive-selection");
  assert.equal(entry!.action, "selection.adaptive_promote");

  for (const id of [duplicate, rejected, second]) {
    const [p] = await sql`SELECT selected FROM publications WHERE article_id=${id}`;
    assert.equal(p!.selected, false, `${id} should remain unselected`);
  }
});

test("surge tightens the bar for brand-new candidates without un-selecting earlier items", async () => {
  const base = new Date("2026-12-28T06:00:00Z");
  const priorIds: string[] = [];
  for (let i = 0; i < 16; i++) {
    priorIds.push(await seedArticle(`surge-${i}`, { score: 82, rawScores: [82, 82], selected: true, discoveredAt: new Date(base.getTime() - (i + 1) * 60_000) }));
  }

  // Borderline T2 (base 76, tightened +4 -> 80) is withheld.
  const borderline = await seedArticle("borderline-77", { score: 77, rawScores: [77, 77], selected: true, discoveredAt: base });
  const [bPub] = await sql`SELECT selected, adaptive_selection_delta FROM publications WHERE article_id=${borderline}`;
  assert.equal(bPub!.selected, false);
  assert.equal(bPub!.adaptive_selection_delta, 4);

  // High-scoring T2 (>= 80) still goes straight through.
  const strong = await seedArticle("strong-82", { score: 82, rawScores: [82, 82], selected: true, discoveredAt: new Date(base.getTime() + 1_000) });
  const [sPub] = await sql`SELECT selected, adaptive_selection_delta FROM publications WHERE article_id=${strong}`;
  assert.equal(sPub!.selected, true);
  assert.equal(sPub!.adaptive_selection_delta, null);

  // Manual override selected=true bypasses tightening.
  const forced = await seedArticle("forced-76", { score: 76, rawScores: [76, 76], selected: false, discoveredAt: new Date(base.getTime() + 2_000), overrideSelected: true });
  const [fPub] = await sql`SELECT selected, adaptive_selection_delta FROM publications WHERE article_id=${forced}`;
  assert.equal(fPub!.selected, true);
  assert.equal(fPub!.adaptive_selection_delta, null);

  // Rebuilding an already-selected item during the surge never withdraws it.
  await publishArticle(priorIds[0]!, { now: new Date(base.getTime() + 3_000) });
  const [priorPub] = await sql`SELECT selected FROM publications WHERE article_id=${priorIds[0]!}`;
  assert.equal(priorPub!.selected, true);
});
