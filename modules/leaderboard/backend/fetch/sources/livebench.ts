// LiveBench 2.0 (Apache 2.0): the latest v2 release's per-suite table under ./data/<YYYYMMDD>/.
// Global Average uses LiveBench's published _overall_weights (Long Agentic 2×, Coding & Design 1.5×,
// others 1×); each ranked board averages its non-overlapping suite pair (50%/50%) and stores per-suite scores.
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { configurationOf, peelEffortSuffix } from "../configuration.ts";
import { competitionRanks } from "../rank.ts";
import type { FetchResult, Fetcher, ParsedRow } from "../types.ts";

const BOARDS = [
  { key: "livebench-general", name: "LiveBench 2.0 Global Average", categories: null as string[] | null, url: "https://livebench.ai/" },
  { key: "livebench-writing", name: "LiveBench 2.0 · 研究与设计", categories: ["Research", "Design"], url: "https://livebench.ai/" },
  { key: "livebench-coding", name: "LiveBench 2.0 · 编程与长程 Agent", categories: ["Coding", "Long Agentic"], url: "https://livebench.ai/" },
  { key: "livebench-reasoning", name: "LiveBench 2.0 · 推理与数据分析", categories: ["Reasoning", "Data Analysis"], url: "https://livebench.ai/" },
];

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const formatReleaseDate = (id: string) => `${id.slice(0, 4)}-${id.slice(4, 6)}-${id.slice(6, 8)}`;

/** The newest LiveBench 2.0 release ID (YYYYMMDD) embedded in the site's JS bundle. */
export function extractLatestV2Release(bundle: string): string {
  const arrays = [...bundle.matchAll(/\[((?:"\d{8}",?){2,})\]/g)]
    .map((m) => m[1]!.match(/\d{8}/g)!)
    .filter((dates) => dates.every((d) => d >= "20260101" && d <= "20991231"));
  const dates = arrays.sort((a, b) => b.length - a.length)[0];
  if (!dates?.length) throw new Error("livebench: v2 release list not found");
  return [...dates].sort().pop()!;
}

async function latestV2Release(): Promise<string> {
  const home = (await guardedFetch("https://livebench.ai/", { timeoutMs: 30_000 })).text();
  const js = /src="\.?\/?(static\/js\/main\.[a-z0-9]+\.js)"/.exec(home)?.[1];
  if (!js) throw new Error("livebench: bundle not found");
  const bundle = (await guardedFetch(`https://livebench.ai/${js}`, { timeoutMs: 30_000, maxBytes: 16 * 1024 * 1024 })).text();
  return extractLatestV2Release(bundle);
}

function parseCsv(text: string): string[][] {
  return text.trim().split(/\r?\n/).map((l) => l.split(","));
}

/** Parses one LiveBench 2.0 release (exported for unit tests). */
export function parseLiveBenchV2(
  releaseId: string,
  rawCategories: Record<string, unknown>,
  csvText: string,
  upstream: string | null,
): FetchResult[] {
  const release = /^\d{8}$/.test(releaseId) ? formatReleaseDate(releaseId) : releaseId;
  const categories = Object.fromEntries(
    Object.entries(rawCategories).filter((entry): entry is [string, string[]] => Array.isArray(entry[1])),
  );
  const rawWeights = rawCategories._overall_weights;
  const overallWeights = rawWeights && typeof rawWeights === "object" && !Array.isArray(rawWeights)
    ? rawWeights as Record<string, number>
    : {};
  const [header, ...lines] = parseCsv(csvText);
  const col = new Map((header ?? []).map((h, i) => [h.trim(), i]));
  const publishedAt = upstream ? new Date(upstream).toISOString() : null;
  const out: FetchResult[] = [];

  for (const b of BOARDS) {
    const cats = b.categories ?? Object.keys(categories);
    const scored: Array<{ model: string; score: number; catScores: Record<string, number> }> = [];
    for (const line of lines) {
      const model = line[0]?.trim();
      if (!model) continue;
      const catScores: Record<string, number> = {};
      for (const c of cats) {
        const tasks = categories[c] ?? [];
        const vals = tasks
          .map((t) => {
            const cell = line[col.get(t) ?? -1]?.trim() ?? "";
            return cell === "" ? NaN : Number(cell);
          })
          .filter((v) => Number.isFinite(v));
        if (vals.length === tasks.length && vals.length) catScores[c] = mean(vals);
      }
      if (b.categories) {
        if (Object.keys(catScores).length !== cats.length) continue;
        scored.push({ model, score: mean(cats.map((c) => catScores[c]!)), catScores });
      } else {
        // LiveBench 2.0 Overall: weighted mean over available suites (missing/blank suites excluded).
        let weightedSum = 0;
        let weightTotal = 0;
        for (const [c, v] of Object.entries(catScores)) {
          const w = typeof overallWeights[c] === "number" && overallWeights[c]! > 0 ? overallWeights[c]! : 1;
          weightedSum += v * w;
          weightTotal += w;
        }
        if (weightTotal <= 0) continue;
        scored.push({ model, score: weightedSum / weightTotal, catScores });
      }
    }

    const ranks = competitionRanks(scored.map((s) => s.score));
    const rows: ParsedRow[] = scored.map(({ model, score, catScores }, i) => {
      const peeled = peelEffortSuffix(model);
      const componentMeta = Object.fromEntries(
        Object.entries(catScores).map(([c, v]) => [`livebenchCategoryScore:${c}`, v]),
      );
      return {
        sourceModelName: model,
        keyName: slug(model),
        baseName: peeled.base,
        configuration: configurationOf(peeled.tier ? [peeled.tier] : []),
        metricKey: b.key,
        metricName: b.name,
        rawScore: score,
        sourceRank: ranks[i],
        metadata: {
          release,
          generation: "v2",
          categories: cats.join(" + "),
          categoryCount: cats.length,
          metricDirection: "HIGHER",
          ...componentMeta,
        },
      };
    });

    out.push({
      sourceKey: b.key,
      sourceName: b.name,
      sourceUrl: `https://livebench.ai/data/${releaseId}/table.csv`,
      license: "Apache 2.0",
      attributionUrl: b.url,
      publishedAt,
      rows,
      metadata: {
        release,
        generation: "v2",
        upstreamPublishedAt: publishedAt,
        sourceOperator: "LiveBench",
        sourceFamily: "rolling-objective",
        metricCount: 1,
      },
    });
  }
  return out;
}

export const livebench: Fetcher = {
  sourceKeys: BOARDS.map((b) => b.key),
  async fetch() {
    const releaseId = await latestV2Release();
    const [catRes, tableRes] = await Promise.all([
      guardedFetch(`https://livebench.ai/data/${releaseId}/categories.json`, { timeoutMs: 30_000 }),
      guardedFetch(`https://livebench.ai/data/${releaseId}/table.csv`, { timeoutMs: 30_000 }),
    ]);
    if (catRes.status !== 200) throw new Error(`livebench v2 categories ${releaseId} HTTP ${catRes.status}`);
    if (tableRes.status !== 200) throw new Error(`livebench v2 table ${releaseId} HTTP ${tableRes.status}`);
    const rawCategories = JSON.parse(catRes.text()) as Record<string, unknown>;
    return parseLiveBenchV2(releaseId, rawCategories, tableRes.text(), tableRes.headers.get("last-modified"));
  },
};
