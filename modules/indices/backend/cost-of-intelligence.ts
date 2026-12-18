// The cost-of-intelligence index (docs/plans/cost-of-intelligence.md): for each GPQA Diamond threshold,
// the cheapest first-party API price at which a model at or above it could be bought on each date.
// Computed on read from the leaderboard's Epoch snapshot, its seed file of official prices and the dated
// price history in seeds/; nothing is stored. The leaderboard's live prices (from OpenRouter, sometimes a
// third-party host's) are not read, so they never show as price cuts.
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "@aihot/backend/db";
import { cached } from "@aihot/backend/lib/cache";
import { beijingDate } from "@aihot/contracts/time";
import type { CoiBenchmarkId, CoiPoint, CoiTier, CostOfIntelligence } from "../contracts.ts";

export const PRICE_HISTORY_FILE = path.resolve(import.meta.dirname, "../seeds/price-history.json");
/** The leaderboard's dated file of official prices (its PRICE_FILE); modules read each other's data, not code. */
export const OFFICIAL_PRICE_FILE = path.resolve(import.meta.dirname, "../../leaderboard/seeds/lb-official-prices-2026-09-26.json");

export interface CoiTierSpec {
  readonly key: string;
  readonly threshold: number;
  readonly reference: string;
}

export const TIERS: readonly CoiTierSpec[] = [
  { key: "gpqa-35", threshold: 0.35, reference: "GPT-4" },
  { key: "gpqa-50", threshold: 0.5, reference: "GPT-4o · Claude 3.5 Sonnet" },
  { key: "gpqa-75", threshold: 0.75, reference: "o1" },
  { key: "gpqa-90", threshold: 0.9, reference: "GPT-5.2 · Gemini 3 Pro" },
] as const;

export const FRONTIERMATH_TIERS: readonly CoiTierSpec[] = [
  { key: "fm-15", threshold: 0.15, reference: "o3-mini" },
  { key: "fm-35", threshold: 0.35, reference: "o4-mini" },
  { key: "fm-60", threshold: 0.6, reference: "GPT-5.2" },
  { key: "fm-90", threshold: 0.9, reference: "Claude Fable 5.1" },
] as const;

export interface PriceEntry {
  slug: string;
  from: string;
  currency: "USD" | "CNY";
  input: number;
  output: number;
  source: string | null;
  verified: boolean;
}

/** A model checked and found to have no first-party API price: not a price gap, and never priced in the index. */
export interface NoFirstPartyPrice {
  slug: string;
  checkedOn: string;
  reason: string;
  sources: string[];
}

export interface ScoredModel {
  slug: string;
  name: string;
  provider: string | null;
  releasedOn: string | null;
  score: number;
}

/** The current official price (the leaderboard's seed file), verified on `verifiedOn`. */
export interface CurrentPrice extends Omit<PriceEntry, "from" | "verified"> {
  verifiedOn: string | null;
}

export interface CoiInput {
  today: string;
  models: ScoredModel[];
  history: PriceEntry[];
  current: CurrentPrice[];
  /** CNY per USD; CNY prices are left out without it. */
  usdCny: number | null;
  /** Slugs that currently have a public `/leaderboard/:slug` page. */
  pageSlugs?: ReadonlySet<string>;
}

/** The official prices in the leaderboard's seed file, as current prices. */
export function readOfficialPrices(file = OFFICIAL_PRICE_FILE): CurrentPrice[] {
  const raw = JSON.parse(readFileSync(file, "utf8")) as { verifiedOn: string; prices: Record<string, ["USD" | "CNY", number | null, number | null, number | null, string]> };
  return Object.entries(raw.prices).flatMap(([slug, [currency, input, output, , source]]) =>
    input === null || output === null ? [] : [{ slug, currency, input, output, source, verifiedOn: raw.verifiedOn }]);
}

export function readPriceHistoryMeta(file = PRICE_HISTORY_FILE): { verifiedOn: string | null; prices: PriceEntry[]; noFirstPartyPrice: NoFirstPartyPrice[] } {
  const raw = JSON.parse(readFileSync(file, "utf8")) as { verifiedOn?: string; prices: PriceEntry[]; noFirstPartyPrice?: NoFirstPartyPrice[] };
  return { verifiedOn: typeof raw.verifiedOn === "string" ? raw.verifiedOn : null, prices: raw.prices, noFirstPartyPrice: raw.noFirstPartyPrice ?? [] };
}

export function readPriceHistory(file = PRICE_HISTORY_FILE): PriceEntry[] {
  return readPriceHistoryMeta(file).prices;
}

const blended = (input: number, output: number) => (3 * input + output) / 4;

/**
 * A model's prices by the date each took effect. The dated history comes first; a current price that
 * differs from its last entry took effect by the day it was verified. A model with no history has had
 * its current price since release.
 */
function timeline(model: ScoredModel, history: PriceEntry[], current: CurrentPrice | undefined): PriceEntry[] {
  const own = history.filter((p) => p.slug === model.slug).sort((a, b) => a.from.localeCompare(b.from));
  if (!current) return own;
  const last = own.at(-1);
  if (!last) return model.releasedOn ? [{ ...current, from: model.releasedOn, verified: true }] : [];
  const changed = last.currency !== current.currency || last.input !== current.input || last.output !== current.output;
  if (changed && current.verifiedOn && current.verifiedOn > last.from) own.push({ ...current, from: current.verifiedOn, verified: true });
  return own;
}

export function computeCostOfIntelligence(input: CoiInput, tierDefs: readonly CoiTierSpec[] = TIERS): Omit<CostOfIntelligence, "fx" | "gpqa" | "frontierMath"> {
  const usd = (currency: string, amount: number) => (currency === "CNY" ? (input.usdCny ? amount / input.usdCny : null) : amount);
  const currentBySlug = new Map(input.current.map((p) => [p.slug, p]));
  const priced = input.models
    .map((model) => ({
      model,
      prices: timeline(model, input.history, currentBySlug.get(model.slug))
        .filter((p) => p.from <= input.today)
        .flatMap((p) => {
          const price = usd(p.currency, blended(p.input, p.output));
          return price === null ? [] : [{ ...p, price }];
        }),
    }))
    .filter((m) => m.prices.length > 0);
  const dates = [...new Set(priced.flatMap((m) => m.prices.map((p) => p.from)))].sort();

  const tiers: CoiTier[] = tierDefs.map((tier) => {
    const eligible = priced.filter((m) => m.model.score >= tier.threshold);
    const points: CoiPoint[] = [];
    for (const date of dates) {
      // A tie keeps the model already on the line, so a launch at the same price is not a step.
      const last = points.at(-1);
      let best: { model: ScoredModel; price: PriceEntry & { price: number } } | null = null;
      for (const m of eligible) {
        const price = m.prices.findLast((p) => p.from <= date);
        if (!price) continue;
        const tie = best && price.price === best.price.price;
        if (!best || price.price < best.price.price || (tie && (m.model.slug === last?.model.slug || (best.model.slug !== last?.model.slug && m.model.slug < best.model.slug)))) best = { model: m.model, price };
      }
      if (!best || (last && last.model.slug === best.model.slug && last.price === best.price.price)) continue;
      points.push({
        date,
        price: best.price.price,
        model: {
          slug: best.model.slug,
          name: best.model.name,
          provider: best.model.provider,
          ...(input.pageSlugs?.has(best.model.slug) ? { hasPage: true } : {}),
        },
        score: best.model.score,
        currency: best.price.currency,
        input: best.price.input,
        output: best.price.output,
        source: best.price.source,
        verified: best.price.verified,
      });
    }
    const first = points[0];
    const now = points.at(-1);
    return {
      key: tier.key,
      threshold: tier.threshold,
      reference: tier.reference,
      points,
      ratio: first && now && points.length > 1 ? first.price / now.price : null,
      halvingMonths: halvingMonths(points, input.today),
    };
  });
  return { asOf: input.today, tiers, modelCount: priced.length };
}

/**
 * Months for the line to halve: a least-squares fit of log2(price) on months, with the step line read on
 * the first day of every month from its first point to today. Null under three samples or when the fit
 * does not fall.
 */
export function halvingMonths(points: readonly Pick<CoiPoint, "date" | "price">[], today: string): number | null {
  if (points.length < 2) return null;
  const samples: Array<[number, number]> = [];
  let [year, month] = points[0]!.date.split("-").map(Number) as [number, number];
  for (let i = 0; ; i++) {
    const day = `${year}-${String(month).padStart(2, "0")}-01`;
    if (day > today) break;
    const point = points.findLast((p) => p.date <= day);
    if (point) samples.push([i, Math.log2(point.price)]);
    month += 1;
    if (month > 12) [year, month] = [year + 1, 1];
  }
  if (samples.length < 3) return null;
  const n = samples.length;
  const mx = samples.reduce((s, [x]) => s + x, 0) / n;
  const my = samples.reduce((s, [, y]) => s + y, 0) / n;
  const sxx = samples.reduce((s, [x]) => s + (x - mx) ** 2, 0);
  const slope = samples.reduce((s, [x, y]) => s + (x - mx) * (y - my), 0) / sxx;
  return slope < 0 ? -1 / slope : null;
}

async function loadScoredSnapshot(sourceKey: string) {
  const [snapshot] = await sql<{ id: string; fetched_at: Date; attribution_url: string | null; license: string | null }[]>`
    SELECT id, fetched_at, attribution_url, license FROM lb_snapshots WHERE source_key = ${sourceKey} ORDER BY fetched_at DESC LIMIT 1`;
  const models = snapshot
    ? await sql<ScoredModel[]>`
        SELECT m.slug, m.name, m.provider, to_char(m.released_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "releasedOn", max(s.raw_score) AS score
        FROM lb_scores s JOIN lb_models m ON m.id = s.model_id
        WHERE s.snapshot_id = ${snapshot.id} AND s.raw_score IS NOT NULL
        GROUP BY m.id`
    : [];
  return { snapshot: snapshot ?? null, models };
}

async function load(): Promise<CostOfIntelligence> {
  const [gpqaSnap, fmSnap] = await Promise.all([
    loadScoredSnapshot("epoch-gpqa"),
    loadScoredSnapshot("epoch-frontiermath"),
  ]);
  const [fx] = await sql<{ rate: number; as_of: string }[]>`
    SELECT rate::float8 AS rate, to_char(as_of, 'YYYY-MM-DD') AS as_of FROM fx_rates WHERE pair = 'USD/CNY' ORDER BY as_of DESC LIMIT 1`;
  const pageRows = await sql<{ slug: string }[]>`
    SELECT DISTINCT m.slug FROM lb_rankings r JOIN lb_models m ON m.id = r.model_id WHERE r.rank <= 30`.catch(() => []);
  const pageSlugs = new Set(pageRows.map((r) => r.slug));
  const historyMeta = readPriceHistoryMeta();
  const current = readOfficialPrices();
  const verifiedDates = [historyMeta.verifiedOn, current[0]?.verifiedOn ?? null, ...historyMeta.prices.map((p) => p.from)]
    .filter((d): d is string => Boolean(d))
    .sort();
  const today = beijingDate(new Date());
  const usdCny = fx?.rate ?? null;
  const result = computeCostOfIntelligence({ today, models: gpqaSnap.models, history: historyMeta.prices, current, usdCny, pageSlugs });
  const fmResult = fmSnap.snapshot
    ? computeCostOfIntelligence({ today, models: fmSnap.models, history: historyMeta.prices, current, usdCny, pageSlugs }, FRONTIERMATH_TIERS)
    : null;
  const frontierMath = fmSnap.snapshot && fmResult && fmResult.tiers.some((t) => t.points.length > 0)
    ? {
        id: "frontiermath" as const,
        name: "FrontierMath v2",
        shortName: "FrontierMath",
        modelCount: fmResult.modelCount,
        tiers: fmResult.tiers,
        source: {
          fetchedAt: fmSnap.snapshot.fetched_at.toISOString(),
          url: fmSnap.snapshot.attribution_url ?? null,
          license: fmSnap.snapshot.license ?? null,
        },
      }
    : null;
  return {
    ...result,
    pricesVerifiedOn: verifiedDates.at(-1) ?? null,
    fx: fx ? { rate: fx.rate, asOf: fx.as_of } : null,
    gpqa: { fetchedAt: gpqaSnap.snapshot?.fetched_at.toISOString() ?? "", url: gpqaSnap.snapshot?.attribution_url ?? null, license: gpqaSnap.snapshot?.license ?? null },
    frontierMath,
  };
}

/**
 * Commercially priced GPQA ≥ 75% models missing from the first-party seed files, plus the last verified date.
 * Models listed under `noFirstPartyPrice` (open weights sold only by third-party hosts) are not gaps.
 */
export async function findPriceGaps(): Promise<{ verifiedOn: string | null; missing: Array<{ slug: string; name: string; score: number }> }> {
  const historyMeta = readPriceHistoryMeta();
  const current = readOfficialPrices();
  const covered = new Set([...historyMeta.prices.map((p) => p.slug), ...current.map((p) => p.slug), ...historyMeta.noFirstPartyPrice.map((p) => p.slug)]);
  const verifiedDates = [historyMeta.verifiedOn, current[0]?.verifiedOn ?? null].filter((d): d is string => Boolean(d)).sort();
  const [snapshot] = await sql<{ id: string }[]>`
    SELECT id FROM lb_snapshots WHERE source_key = 'epoch-gpqa' ORDER BY fetched_at DESC LIMIT 1`.catch(() => []);
  if (!snapshot) return { verifiedOn: verifiedDates.at(-1) ?? null, missing: [] };
  const rows = await sql<{ slug: string; name: string; score: number }[]>`
    SELECT m.slug, m.name, max(s.raw_score)::float8 AS score
    FROM lb_scores s
    JOIN lb_models m ON m.id = s.model_id
    JOIN lb_prices p ON p.model_id = m.id
    WHERE s.snapshot_id = ${snapshot.id} AND s.raw_score >= 0.75 AND p.input IS NOT NULL AND p.output IS NOT NULL
    GROUP BY m.id
    ORDER BY max(s.raw_score) DESC`;
  const missing = rows.filter((r) => !covered.has(r.slug) && !/-(?:fallback|self-hosted|oss|together|modal|gguf)$/.test(r.slug));
  return { verifiedOn: verifiedDates.at(-1) ?? null, missing };
}

const index = cached(load, { freshMs: 10 * 60_000, maxStaleMs: 24 * 3600_000 });

export function loadCostOfIntelligence(): Promise<CostOfIntelligence> {
  return index.get();
}

const csvCell = (value: unknown) => {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

/** Every tier's steps as CSV, one row per step with the price's source. */
export function costOfIntelligenceCsv(data: CostOfIntelligence, benchmark: CoiBenchmarkId = "gpqa"): string {
  const isFm = benchmark === "frontiermath";
  const tiers = isFm ? (data.frontierMath?.tiers ?? []) : data.tiers;
  const rows: unknown[][] = [[
    "tier",
    isFm ? "frontiermath_threshold" : "gpqa_threshold",
    "date",
    "blended_usd_per_mtok",
    "model",
    "provider",
    isFm ? "frontiermath" : "gpqa",
    "currency",
    "input_per_mtok",
    "output_per_mtok",
    "verified",
    "source",
  ]];
  for (const tier of tiers) {
    for (const p of tier.points) {
      rows.push([tier.key, tier.threshold, p.date, p.price.toFixed(4), p.model.name, p.model.provider, p.score.toFixed(4), p.currency, p.input, p.output, p.verified, p.source]);
    }
  }
  return rows.map((row) => row.map(csvCell).join(",")).join("\n") + "\n";
}
