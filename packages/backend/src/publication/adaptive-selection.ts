// Adaptive selection threshold: keeps the public selection stream steady without changing model scores,
// static calibration benchmarks, or manual editorial overrides.
// - Drought (long gap since the latest seated live selection): relaxes the bar in steps, promoting at
//   most one best recent near-miss per run (resetting the gap so it never floods).
// - Surge (many seated live selections in the rolling window): tightens the bar for new candidates
//   only, never un-selecting already-published items.
import { SELECTION } from "@aihot/industry/selection";
import { audit } from "../audit.ts";
import { sql, type Tx } from "../db.ts";
import { selectionThreshold } from "../editorial/analyze.ts";
import { republishTx } from "./publish.ts";

export interface AdaptiveConfig {
  readonly enabled: boolean;
  readonly windowHours: number;
  readonly backfillWindowHours: number;
  readonly relaxSteps: ReadonlyArray<{ readonly afterHours: number; readonly delta: number }>;
  readonly tightenSteps: ReadonlyArray<{ readonly minCount: number; readonly delta: number }>;
}

export interface SelectionPace {
  latestSelectedAt: Date | null;
  gapHours: number | null;
  countInWindow: number;
  delta: number;
}

export interface AdaptivePromoteResult {
  promoted: string | null;
  pace: SelectionPace;
  baseThreshold?: number;
  effectiveThreshold?: number;
  score?: number;
}

/** Pure delta computation: surge tightening takes precedence over drought relaxation. */
export function computeAdaptiveDelta(
  pace: { gapHours: number | null; countInWindow: number },
  cfg: AdaptiveConfig = SELECTION.adaptive,
): number {
  if (!cfg.enabled) return 0;
  let tighten = 0;
  for (const step of cfg.tightenSteps) {
    if (pace.countInWindow >= step.minCount && step.delta > tighten) tighten = step.delta;
  }
  if (tighten > 0) return tighten;
  if (pace.gapHours === null) return 0;
  let relax = 0;
  for (const step of cfg.relaxSteps) {
    if (pace.gapHours >= step.afterHours && step.delta < relax) relax = step.delta;
  }
  return relax;
}

/** Clamps the relaxed bar to understandFloor (so only understand-written items enter selection) and 100 above. */
export function effectiveSelectionThreshold(baseThreshold: number, delta: number, floor: number = SELECTION.understandFloor): number {
  if (delta < 0) return Math.max(floor, baseThreshold + delta);
  return Math.min(100, baseThreshold + delta);
}

/** Checks two raw score calls with the exact same sum >= 2 × threshold rule as analyze.ts, falling back to shown score. */
export function scoresMeetThreshold(rawScores: unknown, shownScore: number | null, threshold: number): boolean {
  if (Array.isArray(rawScores) && rawScores.length === 2 && rawScores.every((n) => typeof n === "number" && Number.isFinite(n))) {
    return (rawScores[0] as number) + (rawScores[1] as number) >= 2 * threshold;
  }
  return typeof shownScore === "number" && Number.isFinite(shownScore) && shownScore >= threshold;
}

/** Reads the live seated non-backfill selection cadence up to `now` (reusing publications_selected_release_idx). */
export async function readSelectionPace(
  tx: Tx,
  now: Date = new Date(),
  cfg: AdaptiveConfig = SELECTION.adaptive,
): Promise<SelectionPace> {
  const windowStart = new Date(now.getTime() - cfg.windowHours * 3_600_000);
  const [row] = await tx<{ latest_at: Date | null; count_in_window: number }[]>`
    SELECT max(p.visible_after) AS latest_at,
           count(*) FILTER (WHERE p.visible_after >= ${windowStart})::int AS count_in_window
    FROM publications p
    WHERE p.visibility = 'public' AND p.selected AND p.seat
      AND NOT p.backfill AND p.visible_after IS NOT NULL AND p.visible_after <= ${now}`;
  const latestSelectedAt = row?.latest_at ?? null;
  const gapHours = latestSelectedAt ? Math.max(0, (now.getTime() - latestSelectedAt.getTime()) / 3_600_000) : null;
  const countInWindow = row?.count_in_window ?? 0;
  return { latestSelectedAt, gapHours, countInWindow, delta: computeAdaptiveDelta({ gapHours, countInWindow }, cfg) };
}

interface CandidateRow {
  article_id: string;
  tier: string;
  selection_class: string | null;
  score: string | number | null;
  raw_scores: unknown;
  timeline_at: Date;
}

/**
 * During a drought (delta < 0), promotes the single closest eligible recent near-miss so the gap
 * resets immediately without flooding. Safe under concurrency via advisory transaction lock.
 */
export async function promoteAdaptiveCandidate(now: Date = new Date(), cfg: AdaptiveConfig = SELECTION.adaptive): Promise<AdaptivePromoteResult> {
  if (!cfg.enabled) {
    return { promoted: null, pace: { latestSelectedAt: null, gapHours: null, countInWindow: 0, delta: 0 } };
  }
  return sql.begin(async (tx) => {
    const [lock] = await tx<{ ok: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtext('adaptive_selection')) AS ok`;
    if (!lock?.ok) {
      return { promoted: null, pace: { latestSelectedAt: null, gapHours: null, countInWindow: 0, delta: 0 } };
    }
    const pace = await readSelectionPace(tx, now, cfg);
    if (pace.delta >= 0) return { promoted: null, pace };

    const since = new Date(now.getTime() - cfg.backfillWindowHours * 3_600_000);
    const rows = await tx<CandidateRow[]>`
      SELECT a.id AS article_id, s.tier, s.selection_class, p.score, an.output->'scores' AS raw_scores, a.timeline_at
      FROM publications p
      JOIN articles a ON a.id = p.article_id
      JOIN sources s ON s.id = p.source_id
      LEFT JOIN analyses an ON an.id = p.analysis_id
      LEFT JOIN editorial_overrides eo ON eo.article_id = a.id
      WHERE p.visibility = 'public' AND p.eligible AND NOT p.selected
        AND NOT a.backfill AND a.discovered_at >= ${since} AND a.discovered_at <= ${now}
        AND a.grouping_status = 'complete' AND a.selection_adds_value IS NOT FALSE
        AND s.participation_mode = 'editorial'
        AND p.score IS NOT NULL AND p.score >= ${SELECTION.understandFloor}
        AND (p.adaptive_selection_delta IS NULL OR p.adaptive_selection_delta > 0)
        AND (eo.fields->>'selected') IS NULL
        AND (p.fact_id IS NULL OR NOT EXISTS (
          SELECT 1 FROM publications p2
          WHERE p2.fact_id = p.fact_id AND p2.visibility = 'public' AND p2.selected AND p2.seat
        ))`;

    const eligible = rows.flatMap((row) => {
      const base = selectionThreshold({ tier: row.tier, selectionClass: row.selection_class });
      if (base === null) return [];
      const eff = effectiveSelectionThreshold(base, pace.delta);
      const shown = row.score === null ? null : Number(row.score);
      if (shown === null || !scoresMeetThreshold(row.raw_scores, shown, eff)) return [];
      return [{ articleId: row.article_id, base, eff, shown, below: base - shown, timelineAt: row.timeline_at }];
    });
    if (!eligible.length) return { promoted: null, pace };

    eligible.sort((a, b) =>
      a.below - b.below
      || b.shown - a.shown
      || b.timelineAt.getTime() - a.timelineAt.getTime()
      || a.articleId.localeCompare(b.articleId));
    const best = eligible[0]!;

    const result = await republishTx(tx, best.articleId, { adaptiveDelta: pace.delta, now });
    if (!result?.selected) return { promoted: null, pace };

    const gapLabel = pace.gapHours === null ? "?" : pace.gapHours.toFixed(1);
    await audit(
      "system:adaptive-selection",
      "selection.adaptive_promote",
      `article:${best.articleId}`,
      `空窗 ${gapLabel}h（门槛 ${pace.delta} 分）：基础 ${best.base} → 有效 ${best.eff}，实得 ${best.shown}`,
      { selected: false, adaptive_selection_delta: null },
      { selected: true, adaptive_selection_delta: pace.delta, baseThreshold: best.base, effectiveThreshold: best.eff, score: best.shown },
      { db: tx },
    );
    return { promoted: best.articleId, pace, baseThreshold: best.base, effectiveThreshold: best.eff, score: best.shown };
  });
}
