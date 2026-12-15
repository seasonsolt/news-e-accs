// LiveBench (Apache 2.0): the latest release's per-task table; category scores are means of unrounded
// task scores, and each board averages its category pair (general: all categories).
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { configurationOf, peelEffortSuffix } from "../configuration.ts";
import type { FetchResult, Fetcher, ParsedRow } from "../types.ts";

const BOARDS = [
  { key: "livebench-general", name: "LiveBench Global Average", categories: null as string[] | null, url: "https://livebench.ai/" },
  { key: "livebench-writing", name: "LiveBench · 语言与指令", categories: ["Language", "IF"], url: "https://livebench.ai/#/?cats=Language%2CIF&ft=1" },
  { key: "livebench-coding", name: "LiveBench · 编程综合", categories: ["Coding", "Agentic Coding"], url: "https://livebench.ai/#/?cats=Coding%2CAgentic+Coding&ft=1" },
  { key: "livebench-reasoning", name: "LiveBench · 推理与数学", categories: ["Reasoning", "Mathematics"], url: "https://livebench.ai/#/?cats=Reasoning%2CMathematics&ft=1" },
];

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** The newest release date the site lists (its bundle carries the release array). */
async function latestRelease(): Promise<string> {
  const home = (await guardedFetch("https://livebench.ai/", { timeoutMs: 30_000 })).text();
  const js = /src="\.?\/?(static\/js\/main\.[a-z0-9]+\.js)"/.exec(home)?.[1];
  if (!js) throw new Error("livebench: bundle not found");
  const bundle = (await guardedFetch(`https://livebench.ai/${js}`, { timeoutMs: 30_000, maxBytes: 16 * 1024 * 1024 })).text();
  const arrays = [...bundle.matchAll(/\[((?:"\d{4}-\d{2}-\d{2}",?){3,})\]/g)].map((m) => m[1]!.match(/\d{4}-\d{2}-\d{2}/g)!);
  const dates = arrays.sort((a, b) => b.length - a.length)[0];
  if (!dates?.length) throw new Error("livebench: release list not found");
  return [...dates].sort().pop()!;
}

function parseCsv(text: string): string[][] {
  return text.trim().split(/\r?\n/).map((l) => l.split(","));
}

async function fetchReleaseAsset(file: string) {
  // LiveBench moved v1 release files under /v1/ when launching LiveBench 2.0; fall back to root if needed.
  const primary = await guardedFetch(`https://livebench.ai/v1/${file}`, { timeoutMs: 30_000 });
  if (primary.status === 200) return primary;
  const legacy = await guardedFetch(`https://livebench.ai/${file}`, { timeoutMs: 30_000 });
  if (legacy.status === 200) return legacy;
  throw new Error(`livebench ${file} HTTP ${primary.status}`);
}

export const livebench: Fetcher = {
  sourceKeys: BOARDS.map((b) => b.key),
  async fetch() {
    const release = await latestRelease();
    const tag = release.replaceAll("-", "_");
    const rawCategories = JSON.parse((await fetchReleaseAsset(`categories_${tag}.json`)).text()) as Record<string, unknown>;
    const categories = Object.fromEntries(
      Object.entries(rawCategories).filter((entry): entry is [string, string[]] => Array.isArray(entry[1])),
    );
    const table = await fetchReleaseAsset(`table_${tag}.csv`);
    const upstream = table.headers.get("last-modified");
    const [header, ...lines] = parseCsv(table.text());
    const col = new Map(header!.map((h, i) => [h, i]));
    const out: FetchResult[] = [];
    for (const b of BOARDS) {
      const cats = b.categories ?? Object.keys(categories);
      const rows: ParsedRow[] = [];
      for (const line of lines) {
        const model = line[0]!;
        const categoryScores: number[] = [];
        for (const c of cats) {
          const vals = (categories[c] ?? []).map((t) => Number(line[col.get(t) ?? -1])).filter((v) => Number.isFinite(v));
          if (vals.length === (categories[c] ?? []).length && vals.length) categoryScores.push(mean(vals));
        }
        if (categoryScores.length !== cats.length) continue;
        const peeled = peelEffortSuffix(model);
        rows.push({
          sourceModelName: model,
          keyName: slug(model),
          baseName: peeled.base,
          configuration: configurationOf(peeled.tier ? [peeled.tier] : []),
          metricKey: b.key,
          metricName: b.name,
          rawScore: mean(categoryScores),
          metadata: { release, categories: cats.join(" + "), categoryCount: cats.length, metricDirection: "HIGHER" },
        });
      }
      out.push({
        sourceKey: b.key,
        sourceName: b.name,
        sourceUrl: "https://livebench.ai/",
        license: "Apache 2.0",
        attributionUrl: b.url,
        publishedAt: upstream ? new Date(upstream).toISOString() : null,
        rows,
        metadata: { release, upstreamPublishedAt: upstream ? new Date(upstream).toISOString() : null, sourceOperator: "LiveBench", sourceFamily: "rolling-objective", metricCount: 1 },
      });
    }
    return out;
  },
};
