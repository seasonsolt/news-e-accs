// Method v16: FrontierCode leads the coding budget, and a source whose top ten sit within a few points
// counts at reduced weight. The FrontierCode reader turns Cognition's published JSON into one row per
// model × reasoning effort on the main subset.
import assert from "node:assert/strict";
import { test } from "node:test";
import { extractFrontierCodePayload, parseFrontierCode } from "@aihot/leaderboard/backend/fetch/sources/frontiercode";
import { extractLatestV2Release, parseLiveBenchV2 } from "@aihot/leaderboard/backend/fetch/sources/livebench";
import { isRowCountPlausible } from "@aihot/leaderboard/backend/fetch/refresh";
import { METHOD_VERSION, SATURATION_FACTOR, SATURATION_SPREAD_PP, SATURATION_TOP, SCORING_SOURCES, saturationOf } from "@aihot/leaderboard/backend/method/v16";

test("the coding budget is 12%, led by FrontierCode", () => {
  const coding = SCORING_SOURCES.filter((s) => s.budget === "coding");
  const total = coding.reduce((sum, s) => sum + s.weight, 0);
  assert.ok(Math.abs(total - 0.12) < 1e-9, `coding budget sums to ${total}`);
  const lead = [...coding].sort((a, b) => b.weight - a.weight)[0]!;
  assert.equal(lead.key, "frontiercode");
  assert.equal(lead.weight, 0.048);
  assert.equal(SCORING_SOURCES.find((s) => s.key === "deepswe-v1-1")?.weight, 0.012);
});

test("every scoring source declares its scale; ratings have none", () => {
  for (const s of SCORING_SOURCES) assert.ok(s.scale === 1 || s.scale === 100 || s.scale === null, `${s.key} scale`);
  assert.equal(SCORING_SOURCES.find((s) => s.key === "arena-text")?.scale, null);
  assert.equal(SCORING_SOURCES.find((s) => s.key === "frontiercode")?.scale, 1);
});

test("saturation: top ten within 3 points on a bounded scale", () => {
  assert.equal(SATURATION_TOP, 10);
  assert.equal(SATURATION_SPREAD_PP, 3);
  assert.equal(SATURATION_FACTOR, 0.5);
  const packed = [0.91, 0.905, 0.9, 0.899, 0.895, 0.893, 0.89, 0.889, 0.887, 0.885, 0.5];
  assert.deepEqual(saturationOf(packed, 1), { saturated: true, spreadPp: 2.5 });
  const spread = [91, 88, 86, 84, 80, 79, 77, 75, 70, 66];
  assert.deepEqual(saturationOf(spread, 100), { saturated: false, spreadPp: 25 });
  assert.deepEqual(saturationOf([0.9, 0.87, ...Array(8).fill(0.89)], 1), { saturated: false, spreadPp: 3 }, "exactly 3 points is not saturated");
  assert.deepEqual(saturationOf([1500, 1499, 1498, 1497, 1496, 1495, 1494, 1493, 1492, 1491], null), { saturated: false, spreadPp: null }, "ratings are never checked");
  assert.deepEqual(saturationOf([0.9, 0.9, 0.9], 1), { saturated: false, spreadPp: null }, "fewer than ten models are not checked");
  assert.equal(saturationOf([10, 10.5, 11, 11.2, 11.4, 11.6, 11.8, 12, 12.2, 12.4], 100, "LOWER").saturated, true, "lower-is-better sorts the other way");
});

const run = (score: number | null, correct = 50) => ({ main: { correct, new_score: score, tokens: 1e6, cost: 2.5, duration_min: 30, flagged_rate: 0.01 }, extended: { correct: 70, new_score: 0.1, tokens: 1, cost: 1 } });

test("FrontierCode: one row per model and effort on the main subset", () => {
  const doc = {
    v1: { models: [], harness: {}, efforts: {}, subsets: {}, data: {} },
    v1_1: {
      models: ["gpt-x", "claude-y", "open-z"],
      harness: { "gpt-x": "codex", "claude-y": "claude-code", "open-z": "mini-swe-agent" },
      efforts: { "gpt-x": ["high", "medium"], "claude-y": ["max"], "open-z": ["none"] },
      subsets: { main: 100, extended: 150 },
      data: {
        "gpt-x": { high: run(0.62, 60), medium: run(0.55) },
        "claude-y": { max: run(0.62, 61) },
        "open-z": { none: run(null) },
      },
    },
  };
  const result = parseFrontierCode(doc);
  assert.equal(result.sourceKey, "frontiercode");
  assert.equal(result.attributionUrl, "https://cognition.com/frontiercode");
  assert.equal(result.rows.length, 3, "a run without a score is skipped");
  const [high, medium, claude] = result.rows;
  assert.equal(high!.rawScore, 0.62, "new_score, not the extended subset");
  assert.equal(high!.sampleSize, 100);
  assert.deepEqual([high!.sourceRank, medium!.sourceRank, claude!.sourceRank], [1, 3, 1], "ties share a rank");
  assert.equal(high!.metadata!.harness, "codex");
  assert.equal(high!.metadata!.reasoningEffort, "high");
  assert.equal(claude!.metadata!.correct, 61);
  assert.notEqual(high!.configuration, medium!.configuration, "efforts are distinct configurations");
  assert.throws(() => parseFrontierCode({}), /v1_1 missing/);

  // Next.js RSC payload extraction (split across two __next_f chunks) and direct Revision parsing.
  const embedded = {
    models: ["SWE-2.1", "SWE-1.6"],
    harness: { "SWE-2.1": "Devin CLI", "SWE-1.6": "Devin CLI" },
    efforts: { "SWE-2.1": ["high"], "SWE-1.6": ["na"] },
    subsets: { main: 132 },
    data: { "SWE-2.1": { high: run(0.45, 59) }, "SWE-1.6": { na: run(0.31, 41) } },
  };
  const rsc = `37:["$","$L56",null,{"payload":${JSON.stringify(embedded)}}]`;
  const split = Math.floor(rsc.length / 2);
  const html = `<script>self.__next_f.push([1,${JSON.stringify(rsc.slice(0, split))}])</script><script>self.__next_f.push([1,${JSON.stringify(rsc.slice(split))}])</script>`;
  const parsed = parseFrontierCode(extractFrontierCodePayload(html));
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0]!.sampleSize, 132);
  assert.equal(parsed.rows[1]!.metadata!.reasoningEffort, "na");
  assert.doesNotMatch(parsed.rows[1]!.configuration.label, /\bna\b/i);
});

test("snapshot row-count guard blocks sudden drops on the same version but allows upstream version upgrades", () => {
  assert.equal(isRowCountPlausible(0, { n: 100, metadata: { intelligenceIndexVersion: 4.3 } }, { intelligenceIndexVersion: 5 }), "no rows parsed");
  assert.match(isRowCountPlausible(187, { n: 704, metadata: { intelligenceIndexVersion: 4.3 } }, { intelligenceIndexVersion: 4.3 })!, /only 187 rows/);
  assert.equal(isRowCountPlausible(187, { n: 704, metadata: { intelligenceIndexVersion: 4.3 } }, { intelligenceIndexVersion: 5 }), null);
  assert.equal(isRowCountPlausible(400, { n: 704, metadata: { intelligenceIndexVersion: 4.3 } }, { intelligenceIndexVersion: 4.3 }), null);
});

test("method v17 reads LiveBench 2.0 suites with _overall_weights and pairwise sub-boards", () => {
  assert.equal(METHOD_VERSION, "2026.12-public-consensus-v17");
  const bundle = `const a=["20240624","20251125"];const v2=["20261015","20261106"];`;
  assert.equal(extractLatestV2Release(bundle), "20261106");
  assert.throws(() => extractLatestV2Release(`const x=["20250101","20250201"]`), /release list not found/);

  const categories = {
    Coding: ["code_a", "code_b"],
    "Long Agentic": ["agent_a"],
    Reasoning: ["reason_a"],
    "Data Analysis": ["data_a"],
    Research: ["res_a"],
    Design: ["des_a"],
    Browser: ["web_a"],
    _overall_weights: { "Long Agentic": 2, Coding: 1.5, Design: 1.5 },
  };
  const csv = [
    "model,code_a,code_b,agent_a,reason_a,data_a,res_a,des_a,web_a",
    "gpt-6.2-high,80,90,70,60,80,50,70,40",
    "claude-5.2,90,90,60,80,60,70,70,",
  ].join("\n");
  const results = parseLiveBenchV2("20261106", categories, csv, "Mon, 14 Dec 2026 20:05:00 GMT");
  assert.equal(results.length, 4);

  const general = results.find((r) => r.sourceKey === "livebench-general")!;
  assert.equal(general.metadata?.generation, "v2");
  assert.equal(general.metadata?.release, "2026-11-06");
  // gpt-6.2-high: Coding=85 (*1.5=127.5), Long Agentic=70 (*2=140), Reasoning=60 (*1), Data=80 (*1), Research=50 (*1), Design=70 (*1.5=105), Browser=40 (*1) => 602.5 / 9
  const gptGeneral = general.rows.find((r) => r.sourceModelName === "gpt-6.2-high")!;
  assert.ok(Math.abs(gptGeneral.rawScore - 602.5 / 9) < 1e-9);
  // claude-5.2 has blank Browser => excluded from denominator (weight total = 8): 90*1.5 + 60*2 + 80 + 60 + 70 + 70*1.5 = 570 / 8 = 71.25
  const claudeGeneral = general.rows.find((r) => r.sourceModelName === "claude-5.2")!;
  assert.ok(Math.abs(claudeGeneral.rawScore - 71.25) < 1e-9);
  assert.equal(claudeGeneral.sourceRank, 1);
  assert.equal(gptGeneral.sourceRank, 2);

  const coding = results.find((r) => r.sourceKey === "livebench-coding")!;
  const gptCoding = coding.rows.find((r) => r.sourceModelName === "gpt-6.2-high")!;
  assert.equal(gptCoding.rawScore, 77.5);
  assert.equal(gptCoding.metadata?.["livebenchCategoryScore:Coding"], 85);
  assert.equal(gptCoding.metadata?.["livebenchCategoryScore:Long Agentic"], 70);

  const reasoning = results.find((r) => r.sourceKey === "livebench-reasoning")!;
  assert.equal(reasoning.rows.find((r) => r.sourceModelName === "gpt-6.2-high")!.rawScore, 70);
  const writing = results.find((r) => r.sourceKey === "livebench-writing")!;
  assert.equal(writing.rows.find((r) => r.sourceModelName === "claude-5.2")!.rawScore, 70);
});
