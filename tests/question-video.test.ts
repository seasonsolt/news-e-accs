// The 视频号 series 「AI 一问」: one episode answers one question about one news item, in seven sections
// (question → belief → turn → explain → answer → caveat → takeaway). Covers how a model's drafts become a
// storyboard, the audit that holds an episode to its structure and its sources, the rhythm the code decides,
// the publish pack, what the rendered frames carry and the review of a finished cut. No model is called and
// no database is read: the theme runs from scripts (the daily news video's tests are in wechat-video.test.ts).
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { planBeatTimeline } from "../scripts/question-video.ts";
import { evaluatePublishGate, loadPublishArtifacts } from "../scripts/wechat-video-publish.ts";
import { pickKeyMoments, reviewPacing } from "../scripts/question-video-qa.ts";
import { writePublishPackArtifacts } from "../scripts/question-video-generate-spec.ts";
import { estimateStoryboardTiming } from "../packages/backend/src/newsletter/wechat-video-subtitles.ts";
import { renderCoverHtml, renderVideoCompositionHtml } from "../packages/backend/src/newsletter/question-video-composition.ts";
import {
  isStoryboard,
  sanitizeWechatShortTitle,
  WECHAT_VIDEO_AI_NOTICE,
  WECHAT_VIDEO_LIMITS,
  WECHAT_VIDEO_SERIES,
  type WechatVideoRenderSpec,
  type WechatVideoStoryboard,
} from "@aihot/contracts/question-video";
import {
  auditTextGrounding,
  buildPlatformPublishPack,
  extractFactCheckClaims,
  formatFactCheckMarkdown,
  formatPublishPackMarkdown,
  normalizePronunciation,
} from "@aihot/backend/newsletter/question-video-audit";
import {
  applyRepair,
  assembleStoryboard,
  normalizePlan,
  PlanSchema,
  repairBrief,
  RepairDraftSchema,
  sealStoryboard,
  StoryboardDraftSchema,
  type DraftCandidate,
} from "@aihot/backend/newsletter/question-video-draft";

type BeatInput = Record<string, unknown> & { id: string };
const beat = (id: string, section: string, type: string, narrationDisplay: string, headline: string, extra: Record<string, unknown> = {}): BeatInput => ({
  id, section, type, entryN: 1, headline, colorMood: "brand_default", narrationDisplay, highlightKeywords: [], visualIntent: { kind: "procedural" }, ...extra,
});

test("grounding accepts the same quantity written two ways and catches names and figures the source never gave", () => {
  const corpus = "Startup Anything raised at a $100M valuation. Microsoft Research Asia open-sourced Freehand supporting 128GB RAM with 71.8% accuracy.";
  assert.deepEqual(auditTextGrounding("估值 1 亿美元的 Anything 关停了。Agent 和 SaaS 套壳产品没护城河。", corpus, "b1", "narrationDisplay"), []);
  assert.deepEqual(auditTextGrounding("Freehand 支持 128GB 内存，准确率达到 72%，兼容 MCP 工具。", corpus, "b2", "narrationDisplay"), []);

  // Either end of a range the source gave can be quoted alone; a figure outside it cannot.
  const ranged = "加了防御后，53–96% 的回答带着关键缺陷，没加的是 0–32%。";
  assert.deepEqual(auditTextGrounding("最少的一组 53%，最多的 96%。", ranged, "b4", "narrationDisplay"), []);
  assert.ok(auditTextGrounding("有 60–96% 的回答出了错。", ranged, "b5", "narrationDisplay").some((v) => v.kind === "ungrounded_number" && v.token === "60%"));

  const invented = auditTextGrounding("OpenAI 收购了 Anything 并降价到 199 美元。", corpus, "b3", "narrationDisplay");
  assert.ok(invented.some((v) => v.kind === "ungrounded_entity" && v.token === "OpenAI"));
  assert.ok(invented.some((v) => v.kind === "ungrounded_number" && v.token === "199"));

  const norm = normalizePronunciation("支持 128GB 内存，准确率 71.8%，源码在 SQLite 和 e-acc.ai。");
  assert.match(norm.narrationSpoken, /一百二十八 G/);
  assert.match(norm.narrationSpoken, /百分之七十一点八/);
  assert.match(norm.narrationSpoken, /S Q Lite/);
  assert.match(norm.narrationSpoken, /e acc 点 a i/);
  assert.ok(norm.pronunciationHints.some((h) => h.display === "128GB"));
});

// ── The audit, on its own ─────────────────────────────────────────────────────

const EPISODE = { date: "2026-12-09", issueNumber: 77, site: "e-acc.ai" };
const candidate = (key: string, title: string, body: string, extra: Partial<DraftCandidate> = {}): DraftCandidate => ({
  key, title, body, comment: null, sourceName: "来源", badNews: false, sourceUrl: `https://example.org/${key}`, firstParty: false, preScore: 80, sourceMedia: [], ...extra,
});
const PRICE_CUT = candidate("k1", "OpenAI 宣布 GPT-5.2 推理降价 50%", "OpenAI 今日宣布 GPT-5.2 API 推理价格下调 50%，百万 token 成本降至 1.25 美元。");
const PRICE_PLAN = {
  formula: "misbelief_flip", leadN: 1, supportN: null,
  answer: "单价砍半，账单不一定跟着砍半",
  takeaway: "便宜的东西，人会用得更多",
  question: "单价砍半，账单就能砍半吗？",
  belief: "价格降一半，花的钱也少一半",
  reason: "外行会把单价和账单当成一回事。",
};
const priceDraft = (change: (beats: BeatInput[]) => BeatInput[] = (b) => b) => ({
  cover: { headline: "单价砍半，账单能砍半吗？", highlightWord: "账单" },
  beats: change([
    beat("question", "question", "question_card", PRICE_PLAN.question, PRICE_PLAN.question),
    beat("belief", "belief", "belief_card", "你大概会觉得，价格降一半，花的钱也少一半。", "花的钱也少一半"),
    beat("turn-1", "turn", "number_reveal", "但这次降的是单价。OpenAI 把推理价格下调了 50%。", "", { metric: { value: "50%", label: "推理单价降幅", guess: "账单少一半？" } }),
    beat("explain-1", "explain", "mechanism_steps", "因为单价一降，原来算不过账的活就能干了。活多了，用量就涨。", "便宜了就多用", { steps: [{ label: "单价下降" }, { label: "能干的活变多" }, { label: "用量上涨" }] }),
    beat("explain-2", "explain", "contrast_pair", "所以账单是单价乘用量。一个在降，另一个在涨。", "", { comparison: { beforeLabel: "单价", beforeText: "降了一半", afterLabel: "用量", afterText: "跟着涨" } }),
    beat("answer", "answer", "answer_card", "所以单价砍半，账单不一定跟着砍半。", PRICE_PLAN.answer),
    beat("caveat", "caveat", "caveat_card", "不过用量会涨多少，材料里没有说。用得不多的人，账单确实会降。", "涨多少，材料没说", { colorMood: "cool_analytical" }),
    beat("takeaway", "takeaway", "takeaway_card", "便宜的东西，人会用得更多。先算用量，再算省了多少。", PRICE_PLAN.takeaway),
  ]),
  publishing: { debateQuestion: "降价之后，你是把省下的钱留着，还是拿去多用？", pinnedComment: "", hashtags: ["#OpenAI"], caption: "" },
});
function seal(draft: unknown, candidates: DraftCandidate[] = [PRICE_CUT], planInput: Record<string, unknown> = PRICE_PLAN) {
  const plan = normalizePlan(PlanSchema.parse(planInput), candidates);
  const promptVersions = { plan: "t", storyboard: "t" };
  const sealed = sealStoryboard(
    assembleStoryboard({ plan, draft: StoryboardDraftSchema.parse(draft), siteHost: EPISODE.site, promptVersions }),
    plan,
    EPISODE,
    { repairedBeats: [], promptVersions },
  );
  return { ...sealed, plan };
}
const edit = (id: string, patch: Record<string, unknown>) => (beats: BeatInput[]) => beats.map((b) => (b.id === id ? { ...b, ...patch } : b));
const kinds = (audit: ReturnType<typeof seal>["audit"], hard?: boolean) => audit.violations.filter((v) => hard === undefined || v.hard === hard).map((v) => v.kind);

test("the audit holds an episode to one question answered in order, in plain words, with one thing on screen", () => {
  const clean = seal(priceDraft());
  assert.deepEqual(clean.audit.violations.map((v) => `${v.beatId}:${v.detail}`), []);
  assert.equal(clean.audit.report.overallScore, 100);
  assert.equal(repairBrief(clean.storyboard, clean.audit, clean.plan), null, "nothing to repair");
  const sec = clean.audit.report.estimatedDurationSec;
  assert.ok(sec >= 40 && sec <= WECHAT_VIDEO_LIMITS.targetMaxSec, `estimated ${sec}s`);

  // The first line: a greeting or the series name is a hard failure, a bulletin is sent back once.
  const greeting = seal(priceDraft(edit("question", { narrationDisplay: "今天来看看最新AI新闻，非常精彩" })));
  assert.ok(kinds(greeting.audit, true).includes("stale_opener"));
  const bulletin = seal(priceDraft(edit("question", { narrationDisplay: "OpenAI 宣布 GPT-5.2 降价 50%" })));
  assert.ok(kinds(bulletin.audit, false).includes("hook_weak"));
  assert.ok(bulletin.audit.report.dimensions.questionStrength < 20);
  assert.ok(repairBrief(bulletin.storyboard, bulletin.audit, bulletin.plan), "a weak opening is worth one rewrite");

  // The seven sections, in order, each on its own card.
  const noAnswer = seal(priceDraft((beats) => beats.filter((b) => b.id !== "answer")));
  assert.ok(noAnswer.audit.hardViolations.some((v) => v.kind === "arc_broken" && v.beatId === "episode"));
  assert.equal(repairBrief(noAnswer.storyboard, noAnswer.audit, noAnswer.plan)?.wholeEpisode, true, "a missing section needs the whole episode back");
  const answerFirst = seal(priceDraft((beats) => [beats[0]!, beats[5]!, ...beats.slice(1, 5), ...beats.slice(6)]));
  assert.ok(kinds(answerFirst.audit, true).includes("arc_broken"));
  const wrongCard = seal(priceDraft(edit("belief", { type: "answer_card" })));
  assert.ok(kinds(wrongCard.audit, true).includes("arc_broken"));
  const noCaveat = seal(priceDraft((beats) => beats.filter((b) => b.id !== "caveat")));
  assert.deepEqual(noCaveat.audit.hardViolations, [], "a missing caveat is a warning");
  assert.ok(kinds(noCaveat.audit, false).includes("arc_broken"));
  const noTurn = seal(priceDraft(edit("turn-1", { narrationDisplay: "这次降的是单价。OpenAI 把推理价格下调了 50%。" })));
  assert.ok(noTurn.audit.violations.some((v) => v.kind === "arc_broken" && v.beatId === "turn-1" && !v.hard));

  // The ending is a statement: no question, no sign-off.
  const signOff = seal(priceDraft(edit("takeaway", { narrationDisplay: "便宜的东西，人会用得更多。你怎么看？评论区见。" })));
  assert.ok(signOff.audit.violations.some((v) => v.beatId === "takeaway" && v.kind === "arc_broken"));
  assert.ok(signOff.audit.violations.some((v) => v.beatId === "takeaway" && v.kind === "cliche_warning"));

  // Facts: what a beat says or shows must be in the material; the viewer's wrong guess is exempt.
  const invented = seal(priceDraft(edit("turn-1", { metric: { value: "70%", label: "推理单价降幅", guess: "少 90%？" } })));
  assert.deepEqual(invented.audit.hardViolations.map((v) => [v.beatId, v.field, v.token]), [["turn-1", "metric", "70%"]]);
  assert.equal(invented.audit.report.dimensions.factGrounding, 10);
  const brief = repairBrief(invented.storyboard, invented.audit, invented.plan)!;
  assert.equal(brief.wholeEpisode, false);
  const patched = applyRepair(invented.storyboard, RepairDraftSchema.parse({ beats: [priceDraft().beats[2]] }), invented.plan, EPISODE.site, brief.wholeEpisode);
  assert.deepEqual(patched.repairedBeats, ["turn-1"]);
  assert.equal(patched.storyboard.beats.find((b) => b.id === "turn-1")!.metric!.value, "50%");

  // A figure the plan put into the answer itself: that line is reworded on its own, the card showing it follows.
  const offAnswer = seal(priceDraft(edit("answer", { headline: "" })), [PRICE_CUT], { ...PRICE_PLAN, answer: "账单只会少 20%" });
  assert.ok(offAnswer.audit.hardViolations.some((v) => v.beatId === "episode" && v.field === "answer" && v.token === "20%"));
  const lineBrief = repairBrief(offAnswer.storyboard, offAnswer.audit, offAnswer.plan)!;
  assert.equal(lineBrief.wholeEpisode, false, "one line off does not send the whole episode back");
  const reworded = applyRepair(offAnswer.storyboard, RepairDraftSchema.parse({ spine: { answer: PRICE_PLAN.answer } }), offAnswer.plan, EPISODE.site, lineBrief.wholeEpisode);
  assert.equal(reworded.storyboard.answer, PRICE_PLAN.answer);
  assert.equal(reworded.storyboard.beats.find((b) => b.id === "answer")!.headline, PRICE_PLAN.answer);
  assert.deepEqual(sealStoryboard(reworded.storyboard, offAnswer.plan, EPISODE, { repairedBeats: [], promptVersions: { plan: "t", storyboard: "t" } }).audit.hardViolations, []);

  // Plain words: slogans, model-voice phrases, long unbroken clauses, too many names.
  assert.ok(kinds(seal(priceDraft(edit("answer", { narrationDisplay: "所以这次降价彻底颠覆了行业！" }))).audit, true).includes("banned_hype"));
  assert.ok(kinds(seal(priceDraft(edit("explain-1", { narrationDisplay: "因为它的底层逻辑是，单价一降，用量就涨。" }))).audit, false).includes("cliche_warning"));
  const breathless = seal(priceDraft(edit("explain-1", { narrationDisplay: "因为单价一降原来那些怎么算都算不过账的活现在统统都可以放心大胆地去干了。" })));
  assert.ok(breathless.audit.violations.some((v) => v.kind === "plain_speech" && v.beatId === "explain-1"));
  const crowded = seal(priceDraft(edit("question", { narrationDisplay: "GPT-5.2 的 API 降价，账单能砍半吗？" })));
  assert.ok(crowded.audit.violations.some((v) => v.kind === "plain_speech" && v.beatId === "question"));

  // One thing on screen: the line is short and the card has what it shows.
  assert.ok(kinds(seal(priceDraft(edit("belief", { headline: "价格降了一半所以我花的钱也应该少一半" }))).audit, false).includes("screen_focus"));
  assert.ok(kinds(seal(priceDraft(edit("turn-1", { metric: undefined }))).audit, true).includes("missing_payload"));
  assert.ok(kinds(seal(priceDraft(edit("explain-1", { steps: [{ label: "单价下降" }] }))).audit, true).includes("missing_payload"));

  // Pacing: the turn comes early and the whole thing stays short.
  const slowStart = seal(priceDraft(edit("belief", { narrationDisplay: "你大概会觉得，价格降一半，花的钱也少一半。毕竟买菜是这样，打车是这样，交电费也是这样，凡是按量算钱的东西好像都是这样。" })));
  assert.ok(slowStart.audit.violations.some((v) => v.kind === "pacing_warning" && v.beatId === "turn-1"));
  const padding = Array.from({ length: 4 }, (_, i) => beat(`explain-${i + 3}`, "explain", "picture_beat", "所以省下来的钱，很快又会花到新的活上。这一步和上一步一样，只是换了个地方。再往下，还是同样的道理，同样的账，同样的结果，只是数目比上一轮更大一些。", "钱又花出去了"));
  const long = seal(priceDraft((beats) => [...beats.slice(0, 5), ...padding, ...beats.slice(5)]));
  assert.ok(long.audit.report.estimatedDurationSec > WECHAT_VIDEO_LIMITS.pacingWarnMaxSec);
  assert.ok(long.audit.violations.some((v) => v.kind === "pacing_warning" && v.beatId === "episode"));

  const shrug = priceDraft();
  shrug.publishing.debateQuestion = "你怎么看？";
  assert.ok(seal(shrug).audit.violations.some((v) => v.field === "publishing.debateQuestion"));
});

test("rhythm follows a beat's place: the belief is struck once, a number stays up, and the chime ends the silence before the answer", () => {
  const secondTurn = beat("turn-2", "turn", "picture_beat", "但账单上写的不是单价，是单价乘用量。", "账单是单价乘用量");
  const { storyboard } = seal(priceDraft((beats) => [...beats.slice(0, 3), secondTurn, ...beats.slice(3)]));
  const byId = new Map(storyboard.beats.map((b) => [b.id, b]));
  assert.deepEqual(storyboard.beats.filter((b) => b.sfxCue === "strike").map((b) => b.id), ["turn-1"]);
  assert.ok(byId.get("turn-1")!.delivery.pauseAfterMs > byId.get("turn-2")!.delivery.pauseAfterMs, "the beat that shows a number holds longer");
  assert.equal(byId.get("answer")!.delivery.pauseBeforeMs, WECHAT_VIDEO_LIMITS.answerPauseMs);

  const timeline = planBeatTimeline(storyboard.beats, () => 3);
  const at = timeline.beatTimings.findIndex((b) => b.beatId === "answer");
  const answer = timeline.beatTimings[at]!;
  const before = timeline.beatTimings[at - 1]!;
  const chime = timeline.sfxEvents.find((e) => e.cue === "reveal_chime")!;
  assert.ok(answer.audioStart - before.audioEnd >= WECHAT_VIDEO_LIMITS.answerPauseMs / 1000, "nobody speaks before the answer");
  assert.ok(chime.atSec > before.audioEnd && chime.atSec < answer.audioStart);
  assert.ok(answer.audioStart - chime.atSec < WECHAT_VIDEO_LIMITS.answerPauseMs / 2000, "the chime closes the silence, it does not fill it");
});

test("generated pictures stay within the episode's budget and bad news is told soberly", () => {
  const art = (kind: string) => ({ visualIntent: { kind, prompt: "A single price tag on a wooden table, documentary still life, zero text", motionPrompt: "slow push-in" } });
  const greedy = seal(priceDraft((beats) => beats.map((b) => (["turn-1", "explain-1", "explain-2"].includes(b.id) ? { ...b, ...art("broll_video") } : b.id === "belief" || b.id === "caveat" ? { ...b, ...art("editorial_art") } : b))));
  const picked = greedy.storyboard.beats.map((b) => b.visualIntent.kind);
  assert.equal(picked.filter((k) => k === "broll_video").length, WECHAT_VIDEO_LIMITS.brollMax);
  assert.equal(picked.filter((k) => k === "editorial_art").length, WECHAT_VIDEO_LIMITS.editorialArtMax - 1, "one still is kept for the cover");
  assert.ok(!kinds(greedy.audit, true).includes("gpu_budget"));

  const layoffs = candidate("bad", "某公司裁员并遭集体诉讼", "一家公司裁员 200 人，随后遭到集体诉讼。", { badNews: true });
  const sober = seal(
    {
      ...priceDraft(),
      cover: { headline: "裁了人，为什么还被告？" },
      beats: [
        beat("question", "question", "question_card", "裁了人，为什么还会被告！", "裁了人，为什么还被告？"),
        beat("belief", "belief", "belief_card", "你大概会觉得，给了补偿就没事了。", "给了补偿就没事", { colorMood: "wry_contrast" }),
        beat("turn-1", "turn", "picture_beat", "但这家公司裁员 200 人之后，收到的是一份集体诉讼。", "裁员之后是诉讼"),
        beat("explain-1", "explain", "picture_beat", "因为起诉的人争的不是钱的多少，是程序对不对。", "争的是程序"),
        beat("answer", "answer", "answer_card", "所以补偿给了，不等于程序走对了。", "补偿不等于程序走对"),
        beat("takeaway", "takeaway", "takeaway_card", "裁员的账，最后算的是程序。", "裁员的账，算的是程序"),
      ],
    },
    [layoffs],
    { ...PRICE_PLAN, question: "裁了人，为什么还会被告？", belief: "给了补偿就没事了", answer: "补偿给了，不等于程序走对了", takeaway: "裁员的账，最后算的是程序" },
  );
  assert.ok(sober.storyboard.beats.every((b) => b.delivery.emotion === "sober_factual"));
  assert.ok(sober.storyboard.beats.every((b) => b.colorMood !== "wry_contrast"));
  assert.doesNotMatch(sober.storyboard.beats[0]!.narrationDisplay, /[!！]/);
});

test("the fact-check list flags what has no source, and the publish pack opens every platform on the question", async () => {
  const sources = new Map<string, DraftCandidate>([[PRICE_CUT.key, PRICE_CUT]]);
  const { storyboard } = seal(priceDraft());
  const clean = extractFactCheckClaims(storyboard, sources);
  assert.equal(clean.needsReviewCount, 0);
  assert.ok(clean.claims.some((c) => c.claim === "50%" && c.status === "verified"));

  const doctored = structuredClone(storyboard);
  doctored.beats[2]!.narrationDisplay = "但 OpenAI 刚刚把 GPT-5.2 推理降价 50%，拿下全球第一，还退还 999 美元。";
  doctored.beats[3]!.steps = [{ label: "单价降到 0.5 美元" }, { label: "用量上涨" }];
  doctored.publishing.pinnedComment = "下一代是 GPT-5.21。";
  const fc = extractFactCheckClaims(doctored, sources);
  assert.equal(fc.hasRedFlags, true);
  assert.equal(fc.claims[0]?.status, "needs_review", "what needs review is listed first");
  for (const claim of ["999 美元", "全球第一", "0.5 美元", "GPT-5.21"]) {
    assert.ok(fc.claims.some((c) => c.claim === claim && c.status === "needs_review"), claim);
  }
  assert.ok(fc.claims.some((c) => c.claim === "刚刚" && c.status === "check_time"));
  assert.ok(fc.claims.some((c) => c.claim === "GPT-5.2" && c.status === "verified"));
  const fcMd = formatFactCheckMarkdown(fc);
  assert.match(fcMd, /🔴 待复核/);
  assert.match(fcMd, /🟡 核对时效/);

  const starts = [0, 3.4, 8, 14, 22, 30, 38, 46];
  const pack = buildPlatformPublishPack(storyboard, {
    ...EPISODE,
    siteUrl: "https://e-acc.ai",
    sourceItems: sources,
    beatTimings: storyboard.beats.map((b, i) => ({ beatId: b.id, start: starts[i]!, end: starts[i + 1] ?? 52 })),
  });
  assert.equal(pack.dailyUrl, "https://e-acc.ai/daily/2026-12-09");
  assert.equal(pack.estimatedDurationSec, 52);
  assert.deepEqual(pack.chapters.map((c) => c.time), ["00:00", "00:08", "00:14", "00:30", "00:46"], "question, turn, explanation, answer, takeaway");
  assert.equal(pack.platforms.wechatChannels.caption.split("\n")[0], PRICE_PLAN.question);
  assert.ok(pack.platforms.wechatChannels.caption.includes(`#${WECHAT_VIDEO_SERIES.replace(/\s+/g, "")}`));
  assert.ok(Array.from(pack.platforms.wechatChannels.shortTitle).length <= 16);
  assert.ok(Array.from(pack.platforms.xiaohongshu.title).length <= 20);
  assert.match(pack.platforms.bilibili.description, /00:00/);
  assert.match(pack.platforms.youtube.description, /Chapters:/);
  assert.match(pack.platforms.x.tweet, /https:\/\/e-acc\.ai\/daily\/2026-12-09/);
  assert.ok(pack.platforms.x.thread.at(-1)!.includes(PRICE_PLAN.takeaway));
  const md = formatPublishPackMarkdown(pack);
  for (const heading of [/1\. 视频号/, /2\. X \/ Twitter/, /3\. 小红书/, /4\. B站/, /5\. YouTube/, /6\. 抖音/]) assert.match(md, heading);

  const tmpDir = await mkdtemp(path.join(tmpdir(), "eacc-pack-test-"));
  try {
    const spec: WechatVideoRenderSpec = { ...storyboard, date: EPISODE.date, issueNumber: EPISODE.issueNumber, theme: "amber", site: EPISODE.site, stories: [] };
    const written = await writePublishPackArtifacts(tmpDir, spec, { sourceItems: sources });
    assert.equal(JSON.parse(await readFile(written.publishPackPath, "utf8")).issueNumber, 77);
    assert.equal(JSON.parse(await readFile(written.factCheckPath, "utf8")).hasRedFlags, false);
    assert.match(await readFile(written.publishPackMdPath, "utf8"), /多平台发布包/);
    // A line edited after the check was written is checked again against the same sources.
    spec.factCheck = written.factCheck;
    spec.beats[5]!.headline = "账单反而涨了 888 美元";
    const rechecked = await writePublishPackArtifacts(tmpDir, spec);
    assert.ok(rechecked.factCheck.claims.some((c) => c.claim === "888 美元" && c.status === "needs_review"));
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("every rendered frame carries the question's words and the AI notice, in both shapes and both styles", () => {
  const { storyboard } = seal(priceDraft());
  const spec: WechatVideoRenderSpec = { ...storyboard, date: EPISODE.date, issueNumber: EPISODE.issueNumber, theme: "amber", site: EPISODE.site, stories: [] };
  const timing = estimateStoryboardTiming(spec.beats);
  const fonts = { sans400: "", sans700: "" };
  const text = (html: string) => html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, "");
  for (const aspect of ["9:16", "16:9"] as const) {
    for (const visualStyle of ["editorial_plate", "obsidian"] as const) {
      const video = text(renderVideoCompositionHtml(spec, timing, { aspect, visualStyle, fonts }));
      for (const line of [PRICE_PLAN.question, PRICE_PLAN.answer, PRICE_PLAN.takeaway, "推理单价降幅", "能干的活变多", "跟着涨"]) {
        assert.ok(video.replace(/\s+/g, "").includes(line.replace(/\s+/g, "")), `${aspect} ${visualStyle}: ${line}`);
      }
      assert.ok(video.includes(WECHAT_VIDEO_AI_NOTICE), `${aspect} ${visualStyle}: AI notice`);
      const cover = text(renderCoverHtml(spec, { aspect, visualStyle, fonts })).replace(/\s+/g, "");
      assert.ok(cover.includes("单价砍半，账单能砍半吗？"), `${aspect} ${visualStyle}: cover`);
    }
  }
});

test("review samples every beat, warns on a slow opening and an overlong cut, and the publish gate needs a clean check", () => {
  const beats = Array.from({ length: 9 }, (_, i) => ({
    id: String(i), beatId: String(i), type: "", start: i * 10, end: i * 10 + 10, audioStart: i * 10 + 0.1, audioEnd: i * 10 + 9,
  }));
  const moments = pickKeyMoments(beats, 90, 9);
  assert.ok(beats.every((b) => moments.some((m) => m.t >= b.start && m.t < b.end)));
  assert.match(reviewPacing(beats, 90).warnings.join(" "), /开场/);
  assert.equal(reviewPacing(beats, 96).warnings.length, 2);
  const lateTurn = reviewPacing(beats.map((b, i) => ({ ...b, section: i === 0 ? "question" as const : i === 2 ? "turn" as const : "explain" as const })), 90);
  assert.equal(lateTurn.turnAtSec, 20);
  assert.match(lateTurn.warnings.join(" "), /转折/);
  const artifacts = {
    dir: ".", date: "2026-12-08", videoPath: "video.mp4", cover3x4Path: "cover.png", cover9x16Path: null,
    caption: "一问", shortTitle: "一问", pinnedComment: "", checkText: "没有发现问题。",
    metrics: { qualityScore: 100, durationSec: 75, visualQa: { ok: true }, factCheck: { needsReview: 0 }, qaWarnings: [] },
  };
  assert.equal(evaluatePublishGate("dry-run", artifacts).passed, true);
  assert.equal(evaluatePublishGate("dry-run", { ...artifacts, checkText: "" }).passed, false);
  artifacts.metrics.factCheck.needsReview++;
  assert.equal(evaluatePublishGate("dry-run", artifacts).passed, false);
});

test("the shared publish step uploads an episode's vertical cut under its own series name", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "question-video-publish-"));
  try {
    const mp4 = Buffer.alloc(60_000);
    await writeFile(path.join(dir, "AI一问-2026-12-15-16x9.mp4"), mp4);
    await writeFile(path.join(dir, "AI一问-2026-12-15.mp4"), mp4);
    await writeFile(path.join(dir, "caption.txt"), "AI 不再说“不”，就会教人做坏事吗？\n");
    await writeFile(path.join(dir, "metrics.json"), JSON.stringify({ date: "2026-12-15", series: WECHAT_VIDEO_SERIES, coverHeadline: "不等于" }));
    const artifacts = await loadPublishArtifacts(dir);
    assert.equal(path.basename(artifacts.videoPath), "AI一问-2026-12-15.mp4");
    assert.equal(artifacts.shortTitle, "AI一问 不等于");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("sanitizeWechatShortTitle keeps to the platform's characters, writes decimals out, and stays within 6-16 characters", () => {
  const allowedRe = /^[0-9A-Za-z一-鿿 《》“”：:+？%℃]+$/u;
  const series = WECHAT_VIDEO_SERIES.replace(/\s+/g, "");
  const cases: Array<[string, string | undefined, string]> = [
    ["GPT-6.3 提速不涨价，对手却踩刹车", "2026-12-12", "GPT6点3 提速不涨价"],
    ["Cohere 450M 开源语音，笔记本离线跑！", "2026-12-08", "Cohere 450M 开源语音"],
    ["450M模型：速度+40%，成本降3.5倍！", "2026-12-08", "450M模型：速度+40%"],
    ["「OpenAI」发布《新模型》？", "2026-12-10", "“OpenAI”发布《新模型》？"],
    ["GPT-5", "2026-12-12", `${series} GPT5`],
    ["", "2026-12-12", `${series} 12月12日`],
    ["视频一秒0.01元，降价715×！", "2026-12-10", "视频一秒0点01元 降价715倍"],
  ];
  for (const [raw, date, expected] of cases) {
    const out = sanitizeWechatShortTitle(raw, date);
    assert.equal(out, expected, `raw=${raw}`);
    const len = Array.from(out).length;
    assert.ok(len >= 6 && len <= 16, `expected 6..16 chars, got ${len}: "${out}"`);
    assert.match(out, allowedRe);
  }
});
