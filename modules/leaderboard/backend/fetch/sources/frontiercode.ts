// FrontierCode 1.1 (Cognition): would the maintainer merge this PR? Tasks written by the open-source
// maintainers of each repository, graded by tests, rubrics and verifiers; runs that consult
// solution-bearing sources are zeroed. Each model runs in its own maker's harness (codex,
// claude-code, devin …) at each published reasoning effort; the main subset (100 tasks) is scored.
// As with DeepSWE, the highest reasoning tier run represents the base model.
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { configurationOf, scaffolded } from "../configuration.ts";
import { competitionRanks } from "../rank.ts";
import type { FetchResult, Fetcher, ParsedRow } from "../types.ts";

const PAGE_URL = "https://cognition.com/frontiercode";
const REVISION = "v1_1";
const SUBSET = "main";
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

interface Run {
  correct: number | null;
  new_score: number | null;
  tokens: number | null;
  cost: number | null;
  duration_min?: number | null;
  flagged_rate?: number | null;
}

export interface Revision {
  models: string[];
  harness: Record<string, string>;
  efforts: Record<string, string[]>;
  subsets: Record<string, number>;
  data: Record<string, Record<string, Record<string, Run>>>;
}

function isRevision(value: unknown): value is Revision {
  if (!value || typeof value !== "object") return false;
  const r = value as Partial<Revision>;
  return Array.isArray(r.models) && Boolean(r.data && typeof r.data === "object" && r.harness && r.efforts && r.subsets);
}

/** Extracts the embedded leaderboard Revision JSON from Cognition's Next.js RSC HTML stream. */
export function extractFrontierCodePayload(html: string): Revision {
  const chunks: string[] = [];
  for (const match of html.matchAll(/self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g)) {
    try {
      chunks.push(JSON.parse(`"${match[1]}"`) as string);
    } catch {
      // Ignore unrelated malformed script fragments.
    }
  }
  const stream = chunks.join("");
  const anchor = /"payload":\{"models":\[/.exec(stream);
  if (!anchor) throw new Error("frontiercode: embedded payload not found");
  const start = anchor.index + '"payload":'.length;
  let depth = 0;
  let end = -1;
  let inString = false;
  let escaped = false;
  for (let i = start; i < stream.length; i++) {
    const ch = stream[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  if (end === -1) throw new Error("frontiercode: unterminated embedded payload");
  const parsed = JSON.parse(stream.slice(start, end)) as unknown;
  if (!isRevision(parsed)) throw new Error("frontiercode: embedded payload is not a valid revision");
  return parsed;
}

/** The scored rows of one published revision (exported for tests). */
export function parseFrontierCode(doc: Record<string, Revision> | Revision): FetchResult {
  const rev = isRevision(doc) ? doc : doc[REVISION];
  if (!rev?.data) throw new Error(`frontiercode: revision ${REVISION} missing`);
  const runs: Array<{ model: string; effort: string; harness: string; run: Run }> = [];
  for (const model of rev.models) {
    const harness = rev.harness[model] ?? "unknown";
    for (const effort of rev.efforts[model] ?? []) {
      const run = rev.data[model]?.[effort]?.[SUBSET];
      if (run && typeof run.new_score === "number") runs.push({ model, effort, harness, run });
    }
  }
  const rank = competitionRanks(runs.map((r) => r.run.new_score!));
  const taskCount = rev.subsets[SUBSET] ?? null;
  const rows: ParsedRow[] = runs.map(({ model, effort, harness, run }, i) => {
    const systemId = `frontiercode-1.1:${harness}`;
    const configuration = scaffolded(
      configurationOf(effort !== "none" && effort !== "na" ? [effort] : []),
      [`harness-${slug(harness)}`, `systemid-${slug(systemId)}`],
      [harness, systemId],
    );
    return {
      sourceModelName: model,
      baseName: model,
      organization: null,
      configuration,
      metricKey: "frontiercode",
      metricName: "FrontierCode 1.1",
      rawScore: run.new_score!,
      lowerBound: null,
      upperBound: null,
      sourceRank: rank[i],
      sampleSize: taskCount,
      metadata: {
        harness,
        reasoningEffort: effort,
        systemId,
        subset: SUBSET,
        taskCount,
        correct: run.correct,
        meanCostUsd: run.cost,
        meanTokens: run.tokens,
        meanDurationMin: run.duration_min ?? null,
        flaggedRate: run.flagged_rate ?? null,
        metricDirection: "HIGHER",
      },
    };
  });
  return {
    sourceKey: "frontiercode",
    sourceName: "FrontierCode 1.1",
    sourceUrl: PAGE_URL,
    license: "官方公开结构化结果；按原样引用并链接 Cognition 原页",
    attributionUrl: PAGE_URL,
    publishedAt: null,
    rows,
    metadata: { benchmarkVersion: "1.1", subset: SUBSET, comparisonSubject: "NATIVE_HARNESS_SYSTEM", upstreamTaskCount: taskCount, sourceOperator: "Cognition", sourceFamily: "software-engineering", metricCount: 1 },
  };
}

export const frontiercode: Fetcher = {
  sourceKeys: ["frontiercode"],
  async fetch() {
    const res = await guardedFetch(PAGE_URL, { timeoutMs: 30_000, maxBytes: 8 * 1024 * 1024 });
    if (res.status !== 200) throw new Error(`frontiercode HTTP ${res.status}`);
    return [parseFrontierCode(extractFrontierCodePayload(res.text()))];
  },
};
