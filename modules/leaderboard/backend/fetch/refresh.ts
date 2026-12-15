// The four-times-a-day leaderboard refresh: fetch every upstream source (each on its own — a failing
// source keeps its last snapshot, which the method carries forward), store the snapshots whose content
// changed, update the USD/CNY rate used for prices, fill in seed prices for models that have none and take
// OpenRouter's prices (prices.ts), then run the method round, which publishes only when the evidence changed.
import { sql } from "@aihot/backend/db";
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { runLeaderboardRound, type RoundResult } from "../method/run.ts";
import { importOfficialPrices, refreshPrices } from "../prices.ts";
import { FETCHERS } from "./index.ts";
import { storeSnapshot } from "./store.ts";
import type { FetchResult } from "./types.ts";

export interface SourceState {
  ok: boolean;
  at: string;
  lastOkAt: string | null;
  changed?: boolean;
  rows?: number;
  newModels?: number;
  renamedModels?: number;
  error?: string;
}

const STATE_KEY = "leaderboard.fetch";

const VERSION_KEYS = ["intelligenceIndexVersion", "benchmarkVersion", "release"] as const;

function versionOf(metadata: Record<string, unknown> | null | undefined): string | null {
  if (!metadata) return null;
  for (const key of VERSION_KEYS) {
    const value = metadata[key];
    if (value !== null && value !== undefined && String(value).trim() !== "") return `${key}:${value}`;
  }
  return null;
}

/**
 * A parse that suddenly yields under half the rows of the last snapshot is treated as broken, not as news,
 * unless the upstream benchmark explicitly incremented its published version (e.g. AA Intelligence Index v4 → v5).
 */
export function isRowCountPlausible(
  rowCount: number,
  prev: { n: number | null; metadata?: Record<string, unknown> | null } | undefined,
  nextMetadata?: Record<string, unknown> | null,
): string | null {
  if (!rowCount) return "no rows parsed";
  const prevVersion = versionOf(prev?.metadata);
  const nextVersion = versionOf(nextMetadata);
  const versionChanged = Boolean(prevVersion && nextVersion && prevVersion !== nextVersion);
  if (prev?.n && rowCount < prev.n / 2 && !versionChanged) return `only ${rowCount} rows (last snapshot had ${prev.n})`;
  return null;
}

async function plausible(r: FetchResult): Promise<string | null> {
  if (!r.rows.length) return "no rows parsed";
  const [prev] = await sql<{ n: number | null; metadata: Record<string, unknown> | null }[]>`
    SELECT (metadata->>'rawRowCount')::int AS n, metadata FROM lb_snapshots WHERE source_key = ${r.sourceKey} ORDER BY fetched_at DESC LIMIT 1`;
  return isRowCountPlausible(r.rows.length, prev, r.metadata);
}

export async function fetchSources(opts: { keys?: string[]; force?: boolean } = {}): Promise<Record<string, SourceState>> {
  const [saved] = await sql<{ value: { sources?: Record<string, SourceState> } }[]>`SELECT value FROM settings WHERE key = ${STATE_KEY}`;
  const states: Record<string, SourceState> = { ...(saved?.value.sources ?? {}) };
  const fail = (key: string, error: string) => {
    states[key] = { ok: false, at: new Date().toISOString(), lastOkAt: states[key]?.lastOkAt ?? null, error: error.slice(0, 300) };
  };
  const fetchers = FETCHERS.filter((f) => !opts.keys || f.sourceKeys.some((k) => opts.keys!.includes(k)));
  // Overlap two independent upstream waits. Store in registry order: model identity resolution can
  // depend on a previous source's aliases, so concurrent fetching must not reorder snapshot writes.
  for (let start = 0; start < fetchers.length; start += 2) {
    const batch = fetchers.slice(start, start + 2);
    const fetched = await Promise.allSettled(batch.map((f) => f.fetch()));
    for (const [i, outcome] of fetched.entries()) {
      const f = batch[i]!;
      if (outcome.status === "rejected") {
        for (const k of f.sourceKeys) fail(k, (outcome.reason as Error).message);
        continue;
      }
      const results = outcome.value;
      for (const k of f.sourceKeys) if (!results.some((r) => r.sourceKey === k)) fail(k, "source missing from the fetch result");
      for (const r of results) {
        if (opts.keys && !opts.keys.includes(r.sourceKey)) continue;
        try {
          const problem = opts.force ? (r.rows.length ? null : "no rows parsed") : await plausible(r);
          if (problem) throw new Error(problem);
          const s = await storeSnapshot(r);
          const at = new Date().toISOString();
          states[r.sourceKey] = { ok: true, at, lastOkAt: at, changed: s.changed, rows: s.rows, newModels: s.newModels, renamedModels: s.renamedModels };
        } catch (e) {
          fail(r.sourceKey, (e as Error).message);
        }
      }
    }
  }
  await sql`INSERT INTO settings (key, value, updated_by) VALUES (${STATE_KEY}, ${sql.json({ at: new Date().toISOString(), sources: states } as never)}, 'worker')
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
  return states;
}

/** European Central Bank reference rate via Frankfurter (the rate and date the price column cites). */
export async function refreshFx(): Promise<{ asOf: string; rate: number }> {
  const url = "https://api.frankfurter.app/latest?from=USD&to=CNY";
  const res = await guardedFetch(url, { timeoutMs: 20_000 });
  if (res.status !== 200) throw new Error(`frankfurter HTTP ${res.status}`);
  const d = JSON.parse(res.text()) as { date: string; rates: { CNY?: number } };
  const rate = d.rates.CNY;
  if (!rate || !/^\d{4}-\d{2}-\d{2}$/.test(d.date)) throw new Error("frankfurter: unexpected response");
  await sql`INSERT INTO fx_rates (as_of, pair, rate, source_name, source_url) VALUES (${d.date}, 'USD/CNY', ${rate}, '欧洲央行', ${url}) ON CONFLICT DO NOTHING`;
  return { asOf: d.date, rate };
}

export async function refreshLeaderboard(): Promise<{ sources: { ok: number; changed: string[]; failed: Array<{ key: string; error?: string }> }; fx: unknown; prices: unknown; round: Pick<RoundResult, "status" | "runId" | "reason"> }> {
  const states = await fetchSources();
  const fx = await refreshFx().catch((e: Error) => ({ error: e.message }));
  const seeded = await importOfficialPrices().catch((e: Error) => ({ error: e.message }));
  const prices = "error" in seeded ? seeded : await refreshPrices().catch((e: Error) => ({ error: e.message }));
  const round = await runLeaderboardRound();
  const entries = Object.entries(states);
  return {
    sources: {
      ok: entries.filter(([, s]) => s.ok).length,
      changed: entries.filter(([, s]) => s.ok && s.changed).map(([k]) => k),
      failed: entries.filter(([, s]) => !s.ok).map(([key, s]) => ({ key, error: s.error })),
    },
    fx,
    prices,
    round: { status: round.status, runId: round.runId, reason: round.reason },
  };
}
