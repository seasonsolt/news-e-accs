// The 视频号 v2 edition of 「AI 早报」: rich DB candidate enrichment (wechat_topics, followUpNote,
// full article excerpts, story digests, temporal hot rankings, media assets), 3-stage LLM generation
// (Pass 1 Plan -> Pass 2 Storyboard -> Deterministic Audit -> Conditional Pass 3 Surgical Repair),
// multi-receipt completion, editor storyboard edits, legacy v1 upgrade, and token-gated render API.
// All model calls run against a local HTTP stub.
import { pointModels, stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import sharp from "sharp";
import { detectAuthTextBlock, evaluatePublishGate, resolveOriginalDeclarationConfig } from "../scripts/wechat-video-publish.ts";
import {
  ARK_SEED_AUDIO_DEFAULT_REF_TEMPO,
  ARK_SEED_AUDIO_PRESETS,
  buildArkSeedAudioPrompt,
  buildProportionalWordTimings,
  resolveHybridTtsProvider,
} from "../scripts/wechat-video-tts-cn.ts";
import {
  buildHermesChatArgs,
  classifyTelegramMessage,
  formatHermesPromptWithImage,
  isStaleHermesSessionError,
  parseHermesStreamOutput,
  redactSecrets,
  resolveHermesBridgeConfig,
} from "../scripts/wechat-video-telegram-bot.ts";
import { pickKeyMoments, reviewPacing } from "../scripts/wechat-video-qa.ts";
import { buildBeatSubtitles, estimateStoryboardTiming, formatSubtitlesSrt } from "../packages/backend/src/newsletter/wechat-video-subtitles.ts";
import { renderVideoCompositionHtml } from "../packages/backend/src/newsletter/wechat-video-composition.ts";
import { beijingDate, zonedDateTime } from "@aihot/contracts/time";
import { EDITION_TIMES } from "@aihot/site";
import { isStoryboardV2, sanitizeWechatShortTitle, type WechatVideoRenderSpec, type WechatVideoStoryboard } from "@aihot/contracts/wechat-video";
import { config } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { previewWechatVideoCoverHtml, previewWechatVideoHtml, requestWechatVideoScript, saveWechatEdits, saveWechatVideoScript, wechatExport } from "@aihot/backend/admin/wechat";
import type { HotEntry } from "@aihot/backend/events/hot";
import {
  contrastRatio,
  DEFAULT_EDITORIAL_PALETTE,
  extractDailyPlatePalette,
  MONOCHROME_EDITORIAL_PALETTE,
  paletteFromOfficialDailyArt,
} from "@aihot/backend/newsletter/daily-palette";
import { autoWriteWechatVideoScript, writeWechatVideoScript } from "@aihot/backend/newsletter/wechat-video";
import {
  applyFinalSafetyGuards,
  auditStoryboard,
  auditTextGrounding,
  buildPlatformPublishPack,
  extractFactCheckClaims,
  formatFactCheckMarkdown,
  formatPublishPackMarkdown,
  normalizePronunciation,
  type EvidenceCandidate,
} from "@aihot/backend/newsletter/wechat-video-audit";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  extractOfficialDailyArtFromHtml,
  extractOgImageFromHtml,
  isPrivateOrReservedIp,
  isSafePublicUrl,
  writePublishPackArtifacts,
} from "../scripts/wechat-video-generate-spec.ts";
import { buildApp } from "../apps/api/src/app.ts";

const T = tag();
const TODAY = beijingDate(Date.now());
const TOKEN = `video-token-${T}-0123456789`;
process.env.WECHAT_VIDEO_TOKEN = TOKEN;
process.env.WECHAT_VIDEO_MODEL = "deepseek-flash";
const app = await buildApp();

const SOURCE_T1 = `wv-t1-${T}`;
const SOURCE_MEDIA = `wv-med-${T}`;
const ID_LEAD = `wv-${T}-1`;
const ID_COLEAD = `wv-${T}-2`;
const ID_RAPID1 = `wv-${T}-3`;
const ID_RAPID2 = `wv-${T}-4`;
const ID_ESSAY = `wv-${T}-5`;
const ID_BADNEWS = `wv-${T}-6`;
const ID_EGG = `wv-${T}-7`;
const ID_HIDDEN = `wv-${T}-8`;

before(async () => {
  await sql`DELETE FROM reports WHERE kind = 'daily' AND key = ${TODAY}`;
  await sql`DELETE FROM wechat_videos WHERE report_key = ${TODAY}`;
  await sql`DELETE FROM wechat_topics WHERE report_key = ${TODAY}`;
  await sql`DELETE FROM wechat_comments WHERE report_key = ${TODAY}`;
  await sql`DELETE FROM wechat_issues WHERE report_key = ${TODAY}`;
  await sql`DELETE FROM wechat_illustrations WHERE report_key = ${TODAY}`;

  const now = new Date();
  const windowStart = new Date(now.getTime() - 24 * 3600_000);

  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, first_party, icon_url, next_fetch_at)
    VALUES
      (${SOURCE_T1}, '官方实验室', 'rss', 'T1', 'editorial', true, 'https://example.org/icon-t1.png', '2100-01-01'),
      (${SOURCE_MEDIA}, '科技媒体', 'rss', 'T2', 'editorial', false, 'https://example.org/icon-m.png', '2100-01-01')
    ON CONFLICT (id) DO NOTHING`;

  // Seed story + digest for lead (with matching story_digests row so storyTexts() verifies it as current)
  const [leadStory] = await sql<{ id: number; public_id: string }[]>`
    INSERT INTO stories (public_id, title, summary, digest, digest_updated_at)
    VALUES (${randomUUID()}, 'YouTube 取消纯 AI 音乐变现资格', 'YouTube 调整合作伙伴分成政策，取消纯 AI 批量生成音乐频道的广告分成，保护原创音乐人。',
            'YouTube 调整合作伙伴分成政策，取消纯 AI 批量生成音乐频道的广告分成，保护原创音乐人。', now())
    RETURNING id, public_id`;
  const [leadFact] = await sql<{ id: number }[]>`
    INSERT INTO facts (public_id, story_id, title, subject, action, object)
    VALUES (${randomUUID()}, ${leadStory!.id}, 'YouTube 取消 AI 音乐变现', 'YouTube', '取消变现资格', '纯 AI 音乐')
    RETURNING id`;

  const articles: Array<{
    id: string; sourceId: string; title: string; summary: string; bodyText: string; category: string;
    score: number; firstParty: boolean; storyId?: number; factId?: number; media?: unknown[];
  }> = [
    {
      id: ID_LEAD, sourceId: SOURCE_MEDIA, title: "YouTube 正取消 AI 音乐的变现资格",
      summary: "平台开始切断纯 AI 批量生成音乐的广告分成。",
      bodyText: "YouTube announced it is demonetizing purely AI-generated music channels across its Partner Program to protect original creators and rights holders. The move cuts ad revenue for automated upload farms.",
      category: "industry", score: 86, firstParty: false, storyId: leadStory!.id, factId: leadFact!.id,
      media: [{ kind: "image", url: "https://example.org/yt-chart.png", width: 1200, height: 675 }],
    },
    {
      id: ID_COLEAD, sourceId: SOURCE_MEDIA, title: "Pangram CEO 表示用户不应将其 AI 检测器视为绝对准确",
      summary: "AI 检测厂商负责人公开提醒不要把检测结果当成百分百实锤。",
      bodyText: "Pangram CEO explicitly warned users not to treat their AI content detector as 100% infallible, noting false positives happen in edge cases.",
      category: "industry", score: 82, firstParty: false,
    },
    {
      id: ID_RAPID1, sourceId: SOURCE_MEDIA, title: "初创公司 Anything 在估值达到 1 亿美元一年后关闭 AI 构建器",
      summary: "明星应用构建器在获得高估值一年后宣布关停。",
      bodyText: "Startup Anything raised funding at a $100M valuation last year, and is shutting down its AI app builder twelve months later after failing to sustain retention.",
      category: "industry", score: 84, firstParty: false,
    },
    {
      id: ID_RAPID2, sourceId: SOURCE_T1, title: "微软亚洲研究院开源极简智能体框架 Freehand，性能超越官方框架",
      summary: "极简设计的开源 Agent 框架在评测中达到 71.8% 成功率，超越臃肿框架。",
      bodyText: "Microsoft Research Asia open-sourced Freehand, a minimalist agent framework supporting 128GB unified memory local runs and hitting 71.8% accuracy, outperforming heavyweight official frameworks.",
      category: "ai-products", score: 88, firstParty: true,
    },
    {
      id: ID_ESSAY, sourceId: SOURCE_MEDIA, title: "为何需要 AI 系统工程",
      summary: "一篇关于系统工程方法论的长篇随笔。",
      bodyText: "A long conceptual essay reflecting on why teams need AI systems engineering discipline.",
      category: "opinion", score: 72, firstParty: false,
    },
    {
      id: ID_BADNEWS, sourceId: SOURCE_MEDIA, title: "某科技公司因数据泄露与裁员风波遭到集体诉讼",
      summary: "用户起诉平台泄露隐私且突然裁员。",
      bodyText: "A lawsuit alleges a major data breach affecting users alongside sudden layoffs.",
      category: "industry", score: 75, firstParty: false,
    },
    {
      id: ID_EGG, sourceId: SOURCE_MEDIA, title: "智能烤面包机固件更新后坚持用十四行诗播报天气",
      summary: "一款接入大模型的家用烤面包机出 bug，每次烤吐司都会背诗。",
      bodyText: "A smart toaster firmware bug caused the appliance to recite Shakespearean sonnets about the weather every time bread popped up.",
      category: "ai-products", score: 68, firstParty: false,
    },
    {
      id: ID_HIDDEN, sourceId: SOURCE_MEDIA, title: "被编辑隐藏的测试条目",
      summary: "这条被编辑在工作台隐藏，不应该进入视频。",
      bodyText: "Hidden item that must never appear in the video.",
      category: "industry", score: 80, firstParty: false,
    },
  ];

  for (const a of articles) {
    const pubAt = new Date(now.getTime() - 120_000);
    await sql`INSERT INTO articles (id, source_id, identity_key, url, title, body_text, excerpt, media, discovered_at, timeline_at)
      VALUES (${a.id}, ${a.sourceId}, ${a.id}, ${`https://example.org/${a.id}`}, ${a.title}, ${a.bodyText}, ${a.summary}, ${sql.json((a.media ?? []) as never)}, ${pubAt}, ${pubAt})
      ON CONFLICT (id) DO NOTHING`;
    await sql`INSERT INTO publications (article_id, source_id, title, original_title, summary, reason, category, score, first_party, url, timeline_at, discovered_at, sort_at, visible_after, body_mode, eligible, selected, channel, story_id, fact_id)
      VALUES (${a.id}, ${a.sourceId}, ${a.title}, ${a.title}, ${a.summary}, ${`编辑推荐：${a.summary}`}, ${a.category}, ${a.score}, ${a.firstParty}, ${`https://example.org/${a.id}`}, ${pubAt}, ${pubAt}, ${pubAt}, ${pubAt}, 'summary', true, true, 'news', ${a.storyId ?? null}, ${a.factId ?? null})
      ON CONFLICT (article_id) DO NOTHING`;
  }
  await sql`INSERT INTO fact_articles (fact_id, article_id, role, evidence)
    VALUES (${leadFact!.id}, ${ID_LEAD}, 'primary', 'YouTube is demonetizing purely AI-generated music channels.')
    ON CONFLICT DO NOTHING`;
  // Ensure lead story's summary matches publication summary or digest input so storyTexts() serves it cleanly
  await sql`UPDATE stories SET summary = (SELECT summary FROM publications WHERE article_id = ${ID_LEAD}) WHERE id = ${leadStory!.id}`;

  // Seed wechat_topics (grouping lead + co-lead + followUpNote!)
  await sql`INSERT INTO wechat_topics (report_key, topics, followups, model)
    VALUES (${TODAY}, ${sql.json([{ title: "AI 内容封杀与检测的死循环", entries: [ID_LEAD, ID_COLEAD] }] as never)},
            ${sql.json({ [ID_LEAD]: "相比上月只加标签，今天直接动手砍掉了广告分成。" } as never)}, 'test-model')`;
  await sql`INSERT INTO wechat_comments (report_key, item_id, comment, model)
    VALUES (${TODAY}, ${ID_LEAD}, '靠批量生成音乐薅平台流量的好日子结束了。', 'test-model')`;

  // Seed temporal hot ranking for the lead story
  const hotEntries: HotEntry[] = [{
    rank: 1, storyId: Number(leadStory!.id), storyPublicId: leadStory!.public_id, title: "YouTube 取消 AI 音乐变现",
    heat: 18.5, trend: "up", trendPct: 42.0, badges: ["surge"], participantCount: 9, sourceCount: 5,
    signalCount: 4, reportCount: 5, sourceNames: ["科技媒体", "The Verge"], latestAt: now.toISOString(),
    firstReportAt: now.toISOString(), representativeItemId: ID_LEAD, representativeUrl: `https://example.org/${ID_LEAD}`,
    representativeSource: "科技媒体", participants: [{ name: "科技媒体", kind: "editorial", tier: "T2" }],
  }];
  await sql`INSERT INTO hot_rankings (computed_at, rule_version, entries, published)
    VALUES (${new Date(now.getTime() - 60_000)}, ${`wv-test-${T}`}, ${sql.json(hotEntries as never)}, true)`;

  // Seed daily report
  const content = {
    date: TODAY,
    lead: { title: articles[0]!.title, leadParagraph: articles[0]!.summary },
    leadItemId: ID_LEAD,
    highlights: [ID_COLEAD, ID_RAPID1, ID_RAPID2],
    sections: [
      {
        label: "行业动态",
        items: [ID_LEAD, ID_COLEAD, ID_RAPID1, ID_BADNEWS, ID_HIDDEN].map((id) => {
          const a = articles.find((x) => x.id === id)!;
          return {
            itemId: a.id, title: a.title, summary: a.summary, sourceName: a.sourceId === SOURCE_T1 ? "官方实验室" : "科技媒体",
            sourceUrl: `https://example.org/${a.id}`, firstParty: a.firstParty, ...(a.id === ID_LEAD ? { followUp: "2026-11-20", sources: 5 } : {}),
          };
        }),
      },
      {
        label: "产品发布/更新",
        items: [ID_RAPID2, ID_EGG].map((id) => {
          const a = articles.find((x) => x.id === id)!;
          return { itemId: a.id, title: a.title, summary: a.summary, sourceName: a.sourceId === SOURCE_T1 ? "官方实验室" : "科技媒体", sourceUrl: `https://example.org/${a.id}`, firstParty: a.firstParty };
        }),
      },
      {
        label: "技巧与观点",
        items: [{ itemId: ID_ESSAY, title: articles[4]!.title, summary: articles[4]!.summary, sourceName: "科技媒体", sourceUrl: `https://example.org/${ID_ESSAY}`, firstParty: false }],
      },
    ],
    flashes: [],
    metrics: {},
  };
  await sql`INSERT INTO reports (kind, key, window_start, window_end, content, generated_at)
    VALUES ('daily', ${TODAY}, ${windowStart}, ${now}, ${sql.json(content)}, ${now})`;
});

after(async () => {
  await sql`DELETE FROM hot_rankings WHERE rule_version = ${`wv-test-${T}`}`;
  await app.close();
  await stopBoss();
  await closeDb();
});

const ready = async () => {
  const exported = await wechatExport(TODAY);
  assert.equal(exported.status, "ready");
  return exported as Extract<typeof exported, { status: "ready" }>;
};

test("safety valve: no script is requested while MODEL_CALLS_ENABLED is false", async () => {
  config.modelCallsEnabled = false;
  try {
    assert.match((await ready()).videoUnavailable ?? "", /MODEL_CALLS_ENABLED/);
    await assert.rejects(requestWechatVideoScript(TODAY, "editor"), /MODEL_CALLS_ENABLED/);
    assert.equal((await ready()).video, null);
  } finally {
    config.modelCallsEnabled = true;
  }
});

test("deterministic auditor fixes legacy grounded() false rejections while catching hallucinations & safety violations", () => {
  // 1. Arabic <-> Chinese scale normalization ($100M <-> 1 亿美元) & plain tech terms (SaaS/MCP/Agent)
  const corpus = "Startup Anything raised at a $100M valuation. Microsoft Research Asia open-sourced Freehand supporting 128GB RAM with 71.8% accuracy.";
  assert.deepEqual(
    auditTextGrounding("估值 1 亿美元的 Anything 关停了。Agent 和 SaaS 套壳产品没护城河。", corpus, "b1", "narrationDisplay"),
    [],
    "1 亿美元 matches $100M and Agent/SaaS are allowed plain tech terms",
  );
  assert.deepEqual(
    auditTextGrounding("Freehand 支持 128GB 内存，准确率达到 72%，兼容 MCP 工具。", corpus, "b2", "narrationDisplay"),
    [],
    "128GB matches 128GB, 72% is within tolerance of 71.8%, MCP is plain tech term",
  );

  // 2. Catches hallucinated entity & hallucinated number
  const badEntity = auditTextGrounding("OpenAI 收购了 Anything 并降价到 199 美元。", corpus, "b3", "narrationDisplay");
  assert.ok(badEntity.some((v) => v.kind === "ungrounded_entity" && v.token === "OpenAI"), "catches hallucinated company");
  assert.ok(badEntity.some((v) => v.kind === "ungrounded_number" && v.token === "199"), "catches hallucinated figure");

  // 3. Pronunciation normalization produces exact display <-> spoken hints
  const norm = normalizePronunciation("支持 128GB 内存，准确率 71.8%，源码在 SQLite 和 e-acc.ai。");
  assert.match(norm.narrationSpoken, /一百二十八 G/);
  assert.match(norm.narrationSpoken, /百分之七十一点八/);
  assert.match(norm.narrationSpoken, /S Q Lite/);
  assert.match(norm.narrationSpoken, /e acc 点 a i/);
  assert.ok(norm.pronunciationHints.some((h) => h.display === "128GB"));
  assert.ok(norm.pronunciationHints.some((h) => h.display === "SQLite"));

  // 4. Final safety clamp removes bad-news egg, strips bangs, clamps GPU budget
  const candMap = new Map<string, EvidenceCandidate>([
    ["bad", { key: "bad", title: "裁员与泄露诉讼", body: "裁员", comment: null, sourceName: "媒体", badNews: true }],
  ]);
  const unsafeBoard: WechatVideoStoryboard = {
    schemaVersion: 2,
    archetype: "headline_deep_dive",
    episodeThesis: "测试",
    targetDurationSec: 60,
    bgmProfile: { genre: "modern_tech_pulse", bpm: 110, moodArc: "steady" },
    cover: { eyebrow: "AI 早报", hookHeadline: "太强了！", highlightWord: "不存在的词", teaserStrip: "快讯", entryKey: "bad" },
    beats: [
      {
        id: "b1", section: "hook", type: "cold_open_hook", entryKey: "bad", kicker: "焦点", colorMood: "heat_alert",
        narrationDisplay: "看这条裁员消息！", narrationSpoken: "看这条裁员消息！", pronunciationHints: [],
        highlightKeywords: ["不存在"], delivery: { emotion: "deadpan_wry", pace: "fast", pauseBeforeMs: 150, pauseAfterMs: 200 },
        sfxCue: "impact", bgmSection: "intro_sting",
        visualIntent: { kind: "broll_video", prompt: "scene 1", motionPrompt: "pan", fallbackGraphic: "stat_poster" },
      },
      {
        id: "b2", section: "lead", type: "hero_visual", entryKey: "bad", kicker: "详情", colorMood: "brand_default",
        narrationDisplay: "第二段。", narrationSpoken: "第二段。", pronunciationHints: [],
        highlightKeywords: [], delivery: { emotion: "analytical", pace: "medium", pauseBeforeMs: 200, pauseAfterMs: 200 },
        sfxCue: "whoosh", bgmSection: "bed_analytical",
        visualIntent: { kind: "broll_video", prompt: "scene 2", motionPrompt: "pan", fallbackGraphic: "stat_poster" },
      },
      {
        id: "b3", section: "lead", type: "kpi_metric", entryKey: "bad", kicker: "超预算", colorMood: "brand_default",
        narrationDisplay: "第三段。", narrationSpoken: "第三段。", pronunciationHints: [],
        highlightKeywords: [], delivery: { emotion: "analytical", pace: "medium", pauseBeforeMs: 200, pauseAfterMs: 200 },
        sfxCue: "data_pop", bgmSection: "bed_analytical",
        visualIntent: { kind: "broll_video", prompt: "scene 3", motionPrompt: "pan", fallbackGraphic: "stat_poster" },
      },
      {
        id: "egg-1", section: "egg", type: "egg_punchline", entryKey: "bad", kicker: "彩蛋", colorMood: "wry_contrast",
        narrationDisplay: "开个裁员玩笑。", narrationSpoken: "开个裁员玩笑。", pronunciationHints: [],
        highlightKeywords: [], delivery: { emotion: "deadpan_wry", pace: "measured", pauseBeforeMs: 300, pauseAfterMs: 300 },
        sfxCue: "egg_stamp", bgmSection: "drop_comedy",
        visualIntent: { kind: "procedural", fallbackGraphic: "quote_frame" },
      },
    ],
    publishing: { debateQuestion: "怎么看？", pinnedComment: "留言", hashtags: ["#AI早报"], caption: "测试" },
    meta: {
      curationDecisions: [],
      qualityReport: { overallScore: 0, dimensions: { hookStrength: 0, insightDensity: 0, audioNaturalness: 0, visualVariety: 0, factGrounding: 0 }, hardViolations: [], warnings: [], repairedBeats: [], estimatedDurationSec: 60 },
      promptVersions: { plan: "p", storyboard: "s" },
      receiptIds: [],
    },
  };
  const guarded = applyFinalSafetyGuards(unsafeBoard, candMap);
  assert.equal(guarded.beats.some((b) => b.section === "egg"), false, "bad-news egg is stripped");
  assert.equal(guarded.beats[0]!.delivery.emotion, "sober_factual", "bad-news beat forced to sober_factual");
  assert.doesNotMatch(guarded.beats[0]!.narrationDisplay, /[!！]/, "exclamation marks stripped");
  assert.equal(guarded.beats.filter((b) => b.visualIntent.kind === "broll_video").length, 2, "broll clamped to budget max 2");
  assert.equal(guarded.cover.highlightWord, undefined, "mismatched cover highlightWord dropped");
});

test("3-stage pipeline enriches DB sources, repairs grounding violations, completes all receipts, supports admin edits & token API", async () => {
  const prompts: Array<{ system: string; user: string }> = [];
  const model = await stub((hit, req) => {
    const body = JSON.parse(req.body) as { messages: Array<{ role: string; content: string }> };
    const system = body.messages.find((m) => m.role === "system")?.content ?? "";
    const user = body.messages.find((m) => m.role === "user")?.content ?? "";
    prompts.push({ system, user });

    // Pass 1: Showrunner plan
    if (hit === 1) {
      return {
        id: `wv-plan-${T}`,
        choices: [{
          message: {
            content: JSON.stringify({
              archetype: "thematic_clash",
              episodeThesis: "一边 YouTube 断掉 AI 音乐变现，一边 AI 检测器老板承认测不准，套壳泡沫同步退场。",
              bgmProfile: { genre: "modern_tech_pulse", bpm: 112, moodArc: "hook -> clash -> rapid -> egg -> cta" },
              assignments: [
                { n: 1, role: "lead", reason: "平台直接砍掉 AI 音乐变现，冲击最大" },
                { n: 2, role: "co_lead", reason: "检测器 CEO 叠甲与头条构成强烈反差" },
                { n: 3, role: "rapid_hit", reason: "1 亿美元估值一年关停极具警示意味" },
                { n: 4, role: "skip", reason: "坏消息不放彩蛋且非主线" },
                { n: 5, role: "rapid_hit", reason: "微软亚研院极简开源框架反超官方" },
                { n: 6, role: "egg", reason: "烤面包机念十四行诗极具荒诞感" },
                { n: 7, role: "skip", reason: "概念方法论长文不适合短视频快讯" },
              ],
            }),
          },
        }],
        usage: { prompt_tokens: 100, completion_tokens: 80 },
      };
    }

    // Pass 2: Storyboard with ONE intentional hallucination (999 美元 on rapid-1) to trigger Pass 3 surgical repair!
    if (hit === 2) {
      return {
        id: `wv-board-${T}`,
        choices: [{
          message: {
            content: JSON.stringify({
              cover: {
                eyebrow: "AI 清场日 · 热度 #1",
                hookHeadline: "YouTube 断了 AI 音乐财路",
                headlineLines: ["YouTube 断了", "AI 音乐财路"],
                highlightWord: "AI 音乐",
                teaserStrip: "1 深度碰撞 + 2 硬核快讯 · 含彩蛋",
                entryN: 1,
                artPrompt: "Minimalist editorial artwork on obsidian ground, amber waveform cut by glass barrier, zero text, zero logos",
              },
              beats: [
                {
                  id: "hook", section: "hook", type: "cold_open_hook", entryN: 1, kicker: "今日反差", roleLabel: "焦点",
                  headline: "平台封杀 vs 检测器认怂", colorMood: "heat_alert",
                  narrationDisplay: "YouTube 刚宣布断了 AI 音乐的财路，卖检测器的老板转头劝大家别全信检测器。",
                  narrationSpoken: "YouTube 刚宣布断了 A I 音乐的财路，卖检测器的老板转头劝大家别全信检测器。",
                  pronunciationHints: [{ display: "AI", spoken: "A I" }],
                  highlightKeywords: ["断了 AI 音乐的财路", "别全信检测器"],
                  delivery: { emotion: "hook_punch", pace: "fast", pauseBeforeMs: 150, pauseAfterMs: 280 },
                  sfxCue: "impact", bgmSection: "intro_sting",
                  visualIntent: { kind: "broll_video", prompt: "Glowing amber waveforms fracturing on dark obsidian, zero text", motionPrompt: "Slow cinematic push-in", fallbackGraphic: "versus_card" },
                },
                {
                  id: "lead-1", section: "lead", type: "source_evidence", entryN: 1, kicker: "平台动刀", roleLabel: "头条 · 1/2",
                  headline: "YouTube 取消 AI 音乐分成", colorMood: "brand_default",
                  narrationDisplay: "相比上月只贴标签，YouTube 这次直接砍掉纯 AI 音乐频道的广告分成，给原创音乐人留饭碗。",
                  highlightKeywords: ["广告分成", "原创音乐人"],
                  delivery: { emotion: "authoritative", pace: "medium", pauseBeforeMs: 200, pauseAfterMs: 260 },
                  sfxCue: "whoosh", bgmSection: "bed_analytical",
                  sourceEvidence: { domain: "example.org", sourceName: "科技媒体", firstParty: false, highlightExcerpt: "YouTube 正取消 AI 音乐的变现资格" },
                  visualIntent: { kind: "source_screenshot", useSourceMedia: true, fallbackGraphic: "entity_badge_matrix" },
                },
                {
                  id: "co-lead-1", section: "co_lead", type: "editorial_insight", entryN: 2, kicker: "检测器叠甲", roleLabel: "头条 · 2/2",
                  headline: "检测厂商老板先说测不准", colorMood: "wry_contrast",
                  narrationDisplay: "魔幻的是，主打检测的 Pangram CEO 同一天公开提醒，别把 AI 检测器当成百分百准确。",
                  highlightKeywords: ["Pangram", "百分百准确"],
                  delivery: { emotion: "conversational", pace: "medium", pauseBeforeMs: 280, pauseAfterMs: 300 },
                  sfxCue: "quote_chime", bgmSection: "bed_analytical",
                  quote: { text: "用户不应将 AI 检测器视为绝对准确", attribution: "Pangram CEO" },
                  visualIntent: { kind: "procedural", fallbackGraphic: "quote_frame" },
                },
                {
                  id: "rapid-1", section: "rapid", type: "rapid_card", entryN: 3, kicker: "套壳退场", roleLabel: "快讯 · 01/02",
                  headline: "估值 1 亿美元，一年关停", colorMood: "heat_alert",
                  // Intentional ungrounded 999 美元 to verify Pass 3 surgical repair!
                  narrationDisplay: "去年估值 1 亿美元的 Anything 宣布关停，退还 999 美元订阅费，没护城河的套壳退场极快。",
                  highlightKeywords: ["1 亿美元", "宣布关停"],
                  delivery: { emotion: "urgent_brisk", pace: "fast", pauseBeforeMs: 240, pauseAfterMs: 240 },
                  sfxCue: "data_pop", bgmSection: "bed_driving",
                  metric: { value: "1 亿", unit: "美元", label: "估值一年后关停", sentiment: "alert" },
                  visualIntent: { kind: "procedural", fallbackGraphic: "stat_poster" },
                },
                {
                  id: "rapid-2", section: "rapid", type: "rapid_card", entryN: 4, kicker: "极简反超", roleLabel: "快讯 · 02/02",
                  headline: "微软亚研院开源 Freehand", colorMood: "cool_analytical",
                  narrationDisplay: "微软亚洲研究院开源极简 Agent 框架 Freehand，支持 128GB 本地跑，71.8% 准确率反超官方框架。",
                  highlightKeywords: ["Freehand", "128GB", "71.8%"],
                  delivery: { emotion: "urgent_brisk", pace: "fast", pauseBeforeMs: 220, pauseAfterMs: 280 },
                  sfxCue: "rapid_tick", bgmSection: "bed_driving",
                  metric: { value: "71.8%", label: "极简框架评测反超", sentiment: "up" },
                  visualIntent: { kind: "editorial_art", prompt: "Single amber laser line cutting past complex dark maze, obsidian ground, zero text", fallbackGraphic: "entity_badge_matrix" },
                },
                {
                  id: "egg-1", section: "egg", type: "egg_punchline", entryN: 5, kicker: "今日迷惑", roleLabel: "彩蛋",
                  headline: "烤面包机改行当诗人", colorMood: "wry_contrast",
                  narrationDisplay: "最后来个彩蛋，一款智能烤面包机更新固件后出 bug，每次吐司弹出来都坚持用十四行诗播报天气。",
                  highlightKeywords: ["烤面包机", "十四行诗"],
                  delivery: { emotion: "deadpan_wry", pace: "measured", pauseBeforeMs: 380, pauseAfterMs: 320 },
                  sfxCue: "egg_stamp", bgmSection: "drop_comedy",
                  visualIntent: { kind: "procedural", fallbackGraphic: "quote_frame" },
                },
                {
                  id: "cta", section: "closing", type: "closing_cta", entryN: 1, kicker: "今日一问", roleLabel: "站队",
                  colorMood: "brand_default",
                  narrationDisplay: "你觉得平台该不该一刀切封杀 AI 音乐分成？评论区说说你的看法。完整早报在 e-acc.ai，明天见。",
                  highlightKeywords: ["该不该一刀切", "评论区"],
                  delivery: { emotion: "warm_cta", pace: "medium", pauseBeforeMs: 300, pauseAfterMs: 500 },
                  sfxCue: "closing_chime", bgmSection: "outro_swell",
                  cta: { question: "平台该不该一刀切封杀 AI 音乐分成？", options: ["支持保护原创", "检测不准易误伤"], siteLabel: "e-acc.ai", footerNote: `AI 早报每天 ${EDITION_TIMES.daily} 更新` },
                  visualIntent: { kind: "procedural", fallbackGraphic: "quote_frame" },
                },
              ],
              publishing: {
                debateQuestion: "平台该不该一刀切封杀 AI 音乐分成？",
                pinnedComment: "你站哪一边？完整早报见公众号「e/acc」或 e-acc.ai。",
                hashtags: ["#AI早报", "#人工智能", "#YouTube", "#AI音乐", "#微软开源"],
                caption: "YouTube 断了 AI 音乐财路，但检测器老板自己说测不准？你怎么看？\n\n#AI早报 #人工智能 #YouTube",
              },
            }),
          },
        }],
        usage: { prompt_tokens: 400, completion_tokens: 500 },
      };
    }

    // Pass 3: Surgical repair fixes rapid-1's ungrounded "999 美元"
    return {
      id: `wv-repair-${T}`,
      choices: [{
        message: {
          content: JSON.stringify({
            beats: [{
              id: "rapid-1", section: "rapid", type: "rapid_card", entryN: 3, kicker: "套壳退场", roleLabel: "快讯 · 01/02",
              headline: "估值 1 亿美元，一年关停", colorMood: "heat_alert",
              narrationDisplay: "去年估值 1 亿美元的 Anything 宣布关停，没有护城河的套壳产品退场比想象中快得多。",
              highlightKeywords: ["1 亿美元", "宣布关停"],
              delivery: { emotion: "urgent_brisk", pace: "fast", pauseBeforeMs: 240, pauseAfterMs: 240 },
              sfxCue: "data_pop", bgmSection: "bed_driving",
              metric: { value: "1 亿", unit: "美元", label: "估值一年后关停", sentiment: "alert" },
              visualIntent: { kind: "procedural", fallbackGraphic: "stat_poster" },
            }],
          }),
        },
      }],
      usage: { prompt_tokens: 200, completion_tokens: 120 },
    };
  });

  pointModels(model.url, ["deepseek-flash"]);
  try {
    // Hide ID_HIDDEN before requesting script: hidden entries must never enter Pass 1
    const generated = await ready();
    await saveWechatEdits(TODAY, { revision: generated.revision, edits: { hidden: [ID_HIDDEN] } }, "editor");

    const { request } = await requestWechatVideoScript(TODAY, "editor");
    assert.equal((await ready()).video?.status, "queued");
    await assert.rejects(requestWechatVideoScript(TODAY, "editor"), /正在写/, "one script at a time");
    assert.deepEqual(await writeWechatVideoScript({ date: TODAY, request: "stale-request" }), { status: "superseded" });
    assert.deepEqual(await writeWechatVideoScript({ date: TODAY, request }), { status: "done" });

    // Verify all 3 passes ran
    assert.equal(prompts.length, 3, "Pass 1 Plan + Pass 2 Storyboard + Pass 3 Surgical Repair");
    assert.doesNotMatch(prompts[0]!.user, /被编辑隐藏的测试条目/, "hidden entry excluded from Pass 1");
    assert.match(prompts[0]!.user, /AI 内容封杀与检测的死循环/, "wechat_topics theme heading passed to Pass 1");
    assert.match(prompts[0]!.user, /相比上月只加标签/, "wechat_topics followUpNote passed to Pass 1");
    assert.match(prompts[0]!.user, /热榜#1/, "temporal hot_rankings passed to Pass 1");
    assert.match(prompts[0]!.user, /【坏消息\/禁彩蛋】/, "bad-news safety tag passed to Pass 1");
    assert.match(prompts[1]!.user, /\$100M valuation/, "1,500c full article body_text excerpt passed to Pass 2");
    assert.match(prompts[1]!.user, /多源事件综述：平台开始切断纯 AI 批量生成音乐的广告分成/, "story summary/digest passed to Pass 2");
    assert.match(prompts[2]!.user, /999/, "Pass 3 surgical repair received exact ungrounded 999 violation");

    const { video } = await ready();
    assert.equal(video?.status, "done");
    const board = video!.script!;
    assert.ok(isStoryboardV2(board), "stored script is v2 storyboard");
    assert.equal(board.archetype, "thematic_clash");
    assert.deepEqual(board.meta.qualityReport.repairedBeats, ["rapid-1"], "Pass 3 repaired rapid-1 cleanly");
    assert.deepEqual(board.meta.qualityReport.hardViolations, [], "zero hard violations remain after repair");
    assert.ok(board.meta.qualityReport.overallScore >= 85, `expected score >= 85, got ${board.meta.qualityReport.overallScore}`);
    assert.equal(board.meta.receiptIds.length, 3, "all 3 receipt IDs tracked");

    const rapid1 = board.beats.find((b) => b.id === "rapid-1")!;
    assert.doesNotMatch(rapid1.narrationDisplay, /999/, "hallucinated 999 surgically removed");
    assert.match(rapid1.narrationDisplay, /没有护城河/, "repaired rapid-1 kept insight rather than raw title fallback");

    const rapid2 = board.beats.find((b) => b.id === "rapid-2")!;
    assert.ok(rapid2.pronunciationHints.some((h) => h.display === "128GB"), "128GB normalized into pronunciationHints");
    assert.ok(rapid2.pronunciationHints.some((h) => h.display === "71.8%"), "71.8% normalized into pronunciationHints");

    // Verify ALL 3 receipts completed atomically
    const receipts = await sql<{ status: string; purpose: string }[]>`
      SELECT status, purpose FROM receipts WHERE id = ANY(${board.meta.receiptIds}::bigint[]) ORDER BY id`;
    assert.deepEqual(receipts.map((r) => [r.purpose, r.status]), [
      ["wechat_video_plan", "completed"],
      ["wechat_video_storyboard", "completed"],
      ["wechat_video_repair", "completed"],
    ]);

    // Admin edit: drop egg beat, tweak rapid-2 narration, verify pronunciation & quality refresh
    const editedInput: WechatVideoStoryboard = {
      ...board,
      beats: board.beats
        .filter((b) => b.section !== "egg")
        .map((b) => (b.id === "rapid-2" ? { ...b, narrationDisplay: "微软亚研院开源 Freehand，支持 128GB 显存本地运行。", narrationSpoken: "" } : b)),
    };
    const saveRes = await saveWechatVideoScript(TODAY, { script: editedInput }, "editor");
    assert.equal(saveRes.ok, true);
    assert.equal((await ready()).video?.editedBy, "editor");
    const afterEdit = (await ready()).video!.script!;
    assert.equal(afterEdit.beats.some((b) => b.section === "egg"), false, "editor dropped egg beat");
    assert.match(afterEdit.beats.find((b) => b.id === "rapid-2")!.narrationSpoken, /一百二十八 G/, "save auto-rebuilt spoken text");

    await assert.rejects(
      saveWechatVideoScript(TODAY, { script: { ...afterEdit, cover: { ...afterEdit.cover, hookHeadline: "一".repeat(30) } } }, "editor"),
      /at most 24/,
      "rejects oversized cover headline",
    );

    // Token-protected render API
    assert.equal((await app.inject({ method: "GET", url: `/api/wechat-video/${TODAY}` })).statusCode, 401);
    assert.equal((await app.inject({ method: "GET", url: `/api/wechat-video/${TODAY}`, headers: { authorization: "Bearer wrong-token-0123456789" } })).statusCode, 401);
    const auth = { authorization: `Bearer ${TOKEN}` };
    assert.equal((await app.inject({ method: "GET", url: "/api/wechat-video/2000-01-01", headers: auth })).statusCode, 404);

    const specRes = await app.inject({ method: "GET", url: `/api/wechat-video/${TODAY}`, headers: auth });
    assert.equal(specRes.statusCode, 200);
    assert.equal(specRes.headers["cache-control"], "no-store");
    const spec = specRes.json() as WechatVideoRenderSpec;
    assert.equal(spec.schemaVersion, 2);
    assert.equal(spec.visualStyle, "editorial_plate", "editorial_plate is the default visual style");
    assert.equal(spec.date, TODAY);
    assert.equal(spec.site, new URL(config.siteUrl).host);
    const leadStoryRef = spec.stories.find((s) => s.key === ID_LEAD);
    assert.ok(leadStoryRef, "lead story hydrated in spec.stories");
    assert.equal(leadStoryRef!.hotRank, 1, "hotRank hydrated");
    assert.equal(leadStoryRef!.sourceMedia.length, 1, "article media hydrated");
    assert.equal(leadStoryRef!.sourceMedia[0]!.url, "https://example.org/yt-chart.png");
    assert.ok(spec.plate?.palette, "daily editorial plate & WCAG-AA palette hydrated");
    assert.equal(spec.plate!.imageUrl, `/api/wechat-video/${TODAY}/plate.jpg`, "videoSpec points plate.imageUrl at token-gated plate endpoint");
    assert.ok(contrastRatio(spec.plate!.palette.ink, spec.plate!.palette.paperBg) >= 4.5);
    assert.ok(contrastRatio(spec.plate!.palette.accent, spec.plate!.palette.paperBg) >= 4.5);
    assert.ok(contrastRatio(spec.plate!.palette.skyInk, spec.plate!.palette.skyDark) >= 4.5);
    if (spec.reading) {
      assert.ok(spec.reading.epochProgress >= 0 && spec.reading.epochProgress <= 1, "reading epochProgress in [0,1]");
      assert.ok(spec.reading.tagline.length > 0, "reading tagline populated");
    }

    // Token-gated /api/wechat-video/:date/plate.jpg serves clean JPEG bytes with no-store
    assert.equal((await app.inject({ method: "GET", url: `/api/wechat-video/${TODAY}/plate.jpg` })).statusCode, 401);
    assert.equal((await app.inject({ method: "GET", url: `/api/wechat-video/bad-date/plate.jpg`, headers: auth })).statusCode, 400);
    const plateRes = await app.inject({ method: "GET", url: `/api/wechat-video/${TODAY}/plate.jpg`, headers: auth });
    assert.equal(plateRes.statusCode, 200);
    assert.equal(plateRes.headers["cache-control"], "no-store");
    assert.match(String(plateRes.headers["content-type"]), /^image\/jpeg\b/);
    assert.equal(plateRes.rawPayload[0], 0xff, "plate.jpg returns JPEG SOI byte 0");
    assert.equal(plateRes.rawPayload[1], 0xd8, "plate.jpg returns JPEG SOI byte 1");

    const mediaRes = await app.inject({ method: "GET", url: `/api/wechat-video/${TODAY}/media`, headers: auth });
    assert.equal(mediaRes.statusCode, 200);
    assert.ok(mediaRes.json().stories.some((s: { key: string }) => s.key === ID_LEAD));

    // Hiding an entry after scripting cleanly removes its beat from videoSpec while keeping hook & closing
    const cur = await ready();
    await saveWechatEdits(TODAY, { revision: cur.revision, edits: { hidden: [ID_HIDDEN, ID_RAPID1] } }, "editor");
    const laterSpec = (await app.inject({ method: "GET", url: `/api/wechat-video/${TODAY}`, headers: auth })).json() as WechatVideoRenderSpec;
    assert.equal(laterSpec.beats.some((b) => b.entryKey === ID_RAPID1), false, "hidden entry beat filtered out");
    assert.equal(laterSpec.beats.some((b) => b.section === "hook"), true, "hook preserved");
    assert.equal(laterSpec.beats.some((b) => b.section === "closing"), true, "closing preserved");

    // Admin preview renders live HTML with zero LLM calls even when MODEL_CALLS_ENABLED is off
    config.modelCallsEnabled = false;
    try {
      const stripTags = (html: string) => html.replace(/<[^>]+>/g, "");
      const videoPreview = await previewWechatVideoHtml(TODAY, { script: afterEdit, showSafeOverlay: true });
      assert.ok(videoPreview && videoPreview.durationSec > 10, "video preview renders with estimated duration");
      assert.match(videoPreview.html, /<!doctype html>/i);
      assert.match(stripTags(videoPreview.html), /平台封杀/);
      assert.equal(videoPreview.beats.length, afterEdit.beats.length - 1, "hidden beat excluded from preview too");

      const coverPreview = await previewWechatVideoCoverHtml(TODAY, { script: afterEdit, cropMode: "3:4", visualStyle: "editorial_plate" });
      assert.ok(coverPreview, "cover preview renders with editorial_plate override");
      assert.match(stripTags(coverPreview.html), /YouTube 断了/);
      assert.match(stripTags(coverPreview.html), /AI 音乐财路/);

      const editorialPreview = await previewWechatVideoHtml(TODAY, { script: afterEdit, visualStyle: "editorial_plate" });
      assert.ok(editorialPreview && editorialPreview.durationSec > 10, "editorial_plate video preview renders offline");

      // Preview endpoints strictly require admin auth
      assert.equal((await app.inject({ method: "POST", url: `/api/admin/wechat/${TODAY}/video/preview`, payload: {} })).statusCode, 401);
      assert.equal((await app.inject({ method: "POST", url: `/api/admin/wechat/${TODAY}/video/cover-preview`, payload: {} })).statusCode, 401);
      assert.equal((await app.inject({ method: "GET", url: "/api/admin/wechat/video-font/noto-sans-sc-400.ttf" })).statusCode, 401);
    } finally {
      config.modelCallsEnabled = true;
    }
  } finally {
    await model.close();
  }
});

test("legacy v1 row stored in wechat_videos upgrades cleanly to v2 storyboard on read", async () => {
  const legacy = {
    opening: "旧版开场。",
    segments: [
      { key: ID_LEAD, narration: "旧版重点口播。", points: ["旧要点一"] },
      { key: ID_RAPID2, narration: "旧版快讯。" },
    ],
    egg: null,
    closing: "明天见。",
    caption: "AI 早报｜旧版",
  };
  await sql`UPDATE wechat_videos SET script = ${sql.json(legacy as never)}, status = 'done' WHERE report_key = ${TODAY}`;
  const res = await app.inject({ method: "GET", url: `/api/wechat-video/${TODAY}`, headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(res.statusCode, 200);
  const spec = res.json() as WechatVideoRenderSpec;
  assert.equal(spec.schemaVersion, 2);
  assert.equal(spec.visualStyle, "editorial_plate", "legacy v1 upgrades to default editorial_plate");
  assert.ok(spec.beats.some((b) => b.section === "lead" && b.narrationDisplay === "旧版重点口播。"));
  assert.ok(spec.meta.qualityReport.warnings.some((w) => /旧版/.test(w)));
});

test("autoWriteWechatVideoScript respects MODEL_CALLS_ENABLED, waits for enrichment within grace window, and is strictly idempotent", async () => {
  assert.equal(EDITION_TIMES.daily, "07:00");
  await sql`DELETE FROM wechat_videos WHERE report_key = ${TODAY}`;

  // 1. Respects MODEL_CALLS_ENABLED safety valve
  config.modelCallsEnabled = false;
  try {
    assert.deepEqual(await autoWriteWechatVideoScript(TODAY), { status: "disabled" });
  } finally {
    config.modelCallsEnabled = true;
  }

  // 2. Waits cleanly during 10-minute grace window when comments/topics are missing
  await sql`DELETE FROM wechat_topics WHERE report_key = ${TODAY}`;
  const editionMs = zonedDateTime(TODAY, EDITION_TIMES.daily, config.reportTimeZone).getTime();
  assert.deepEqual(await autoWriteWechatVideoScript(TODAY, { now: editionMs + 5 * 60_000 }), { status: "waiting_enrichment" });

  // 3. Proceeds automatically after 10-minute grace window, generates editorial_plate, and is idempotent on repeat
  let hits = 0;
  const model = await stub((hit) => {
    hits = hit;
    if (hit === 1) {
      return {
        id: `wv-auto-plan-${T}`,
        choices: [{
          message: {
            content: JSON.stringify({
              archetype: "headline_deep_dive",
              episodeThesis: "YouTube 取消纯 AI 音乐分成，行业迎来规则洗牌。",
              bgmProfile: { genre: "morning_observatory", bpm: 108, moodArc: "hook -> deep -> cta" },
              assignments: [
                { n: 1, role: "lead", reason: "头条规则变化" },
                { n: 2, role: "rapid_hit", reason: "检测器表态" },
                { n: 3, role: "rapid_hit", reason: "极简开源反超" },
              ],
            }),
          },
        }],
        usage: { prompt_tokens: 80, completion_tokens: 60 },
      };
    }
    return {
      id: `wv-auto-board-${T}`,
      choices: [{
        message: {
          content: JSON.stringify({
            cover: {
              eyebrow: "AI 规则剧变",
              hookHeadline: "YouTube 断了 AI 音乐分成",
              headlineLines: ["YouTube 断了", "AI 音乐分成"],
              highlightWord: "AI 音乐",
              teaserStrip: "检测器叠甲 · 开源框架反超",
              entryN: 1,
            },
            beats: [
              {
                id: "hook", section: "hook", type: "cold_open_hook", entryN: 1, kicker: "规则变化",
                headline: "平台取消 AI 音乐分成", colorMood: "heat_alert",
                narrationDisplay: "YouTube 取消纯 AI 音乐分成，行业迎来新规。",
                highlightKeywords: ["AI 音乐"],
                delivery: { emotion: "hook_punch", pace: "fast", pauseBeforeMs: 150, pauseAfterMs: 260 },
                sfxCue: "impact", bgmSection: "intro_sting",
                visualIntent: { kind: "procedural", fallbackGraphic: "stat_poster" },
              },
              {
                id: "lead-1", section: "lead", type: "source_evidence", entryN: 1, kicker: "平台新规",
                headline: "YouTube 取消纯 AI 音乐分成", colorMood: "brand_default",
                narrationDisplay: "YouTube 这次直接取消纯 AI 音乐频道的广告分成，给原创音乐人留出空间。",
                highlightKeywords: ["广告分成"],
                delivery: { emotion: "authoritative", pace: "medium", pauseBeforeMs: 180, pauseAfterMs: 220 },
                sfxCue: "quote_chime", bgmSection: "bed_analytical",
                sourceEvidence: { domain: "example.org", sourceName: "科技媒体", firstParty: false, highlightExcerpt: "YouTube 正取消 AI 音乐的变现资格" },
                visualIntent: { kind: "procedural", fallbackGraphic: "quote_frame" },
              },
              {
                id: "lead-2", section: "lead", type: "editorial_insight", entryN: 1, kicker: "影响判断",
                headline: "原创与纯生成正式分层", colorMood: "brand_default",
                narrationDisplay: "规则划清纯生成和人机协作的边界，平台正收紧低门槛套利空间。",
                highlightKeywords: ["人机协作"],
                delivery: { emotion: "analytical", pace: "medium", pauseBeforeMs: 160, pauseAfterMs: 220 },
                sfxCue: "whoosh", bgmSection: "bed_analytical",
                quote: { text: "给原创音乐人留出空间", attribution: "科技媒体" },
                visualIntent: { kind: "procedural", fallbackGraphic: "quote_frame" },
              },
              {
                id: "rapid-1", section: "rapid", type: "rapid_card", entryN: 2, kicker: "检测叠甲",
                headline: "Pangram 提醒别当绝对准确", colorMood: "brand_default",
                narrationDisplay: "Pangram 负责人公开提醒，用户不应把 AI 检测器当成百分百准确。",
                highlightKeywords: ["Pangram"],
                delivery: { emotion: "urgent_brisk", pace: "fast", pauseBeforeMs: 150, pauseAfterMs: 200 },
                sfxCue: "rapid_tick", bgmSection: "bed_driving",
                visualIntent: { kind: "procedural", fallbackGraphic: "quote_frame" },
              },
              {
                id: "closing", section: "closing", type: "closing_cta", entryN: 1, kicker: "今日一问",
                colorMood: "brand_default",
                narrationDisplay: "平台该先停 AI 音乐分成吗？完整早报和原文出处见评论区，明天见。",
                highlightKeywords: ["评论区"],
                delivery: { emotion: "warm_cta", pace: "medium", pauseBeforeMs: 200, pauseAfterMs: 300 },
                sfxCue: "closing_chime", bgmSection: "outro_swell",
                cta: { question: "平台该先停 AI 音乐分成吗？", options: ["该停", "再观察"], siteLabel: "e-acc.ai", footerNote: `完整早报与每日 4K 壁纸见 e-acc.ai 邮件订阅` },
                visualIntent: { kind: "procedural", fallbackGraphic: "versus_card" },
              },
            ],
            publishing: {
              debateQuestion: "平台该先停 AI 音乐分成吗？",
              pinnedComment: "评论区投票，完整早报见 e-acc.ai。",
              hashtags: ["#AI早报", "#人工智能", "#YouTube"],
              caption: "YouTube 取消纯 AI 音乐分成，你怎么看？\n#AI早报 #人工智能",
            },
          }),
        },
      }],
      usage: { prompt_tokens: 200, completion_tokens: 240 },
    };
  });
  pointModels(model.url);
  try {
    const first = await autoWriteWechatVideoScript(TODAY, { now: editionMs + 11 * 60_000 });
    assert.equal(first.status, "done", "auto writer generates storyboard after enrichment grace period");
    const hitsAfterFirst = hits;
    assert.ok(hitsAfterFirst >= 2);

    const [row] = await sql<{ status: string; requested_by: string | null; script: WechatVideoStoryboard }[]>`
      SELECT status, requested_by, script FROM wechat_videos WHERE report_key = ${TODAY}`;
    assert.equal(row?.status, "done");
    assert.equal(row?.requested_by, "system:auto");
    assert.equal(row?.script.visualStyle, "editorial_plate");

    // Second invocation is strictly idempotent (zero model calls)
    const second = await autoWriteWechatVideoScript(TODAY, { now: editionMs + 20 * 60_000 });
    assert.deepEqual(second, { status: "exists" });
    assert.equal(hits, hitsAfterFirst, "idempotent repeat makes zero model calls");

    // Editor-edited row is never overwritten even if status were failed
    await sql`UPDATE wechat_videos SET edited_by = 'editor', status = 'failed' WHERE report_key = ${TODAY}`;
    assert.deepEqual(await autoWriteWechatVideoScript(TODAY, { now: editionMs + 25 * 60_000 }), { status: "edited" });
    assert.equal(hits, hitsAfterFirst, "editor-touched row makes zero model calls");
  } finally {
    await model.close();
  }
});

test("extractDailyPlatePalette enforces WCAG-AA contrast across warm sakura, cool indigo, and invalid inputs", async () => {
  // Composite warm sakura foreground beneath deep teal observatory sky
  const sky = await sharp({ create: { width: 96, height: 42, channels: 3, background: { r: 22, g: 68, b: 92 } } }).png().toBuffer();
  const sakura = await sharp({ create: { width: 96, height: 96, channels: 3, background: { r: 228, g: 158, b: 176 } } })
    .composite([{ input: sky, top: 0, left: 0 }])
    .png()
    .toBuffer();
  const warm = await extractDailyPlatePalette(sakura);
  assert.equal(warm.mood, "warm", "sakura foreground yields warm mood despite dark teal sky");
  for (const [fg, bg, label] of [
    [warm.ink, warm.paperBg, "warm ink/paper"],
    [warm.inkMuted, warm.paperBg, "warm inkMuted/paper"],
    [warm.accent, warm.paperBg, "warm accent/paper"],
    [warm.accent, warm.panelBg, "warm accent/panel"],
    [warm.skyInk, warm.skyDark, "warm skyInk/skyDark"],
  ] as const) {
    assert.ok(contrastRatio(fg, bg) >= 4.5, `${label} contrast must be >= 4.5 (got ${contrastRatio(fg, bg).toFixed(2)})`);
  }

  // Cool indigo monolithic plate
  const indigo = await sharp({ create: { width: 96, height: 96, channels: 3, background: { r: 78, g: 118, b: 196 } } }).png().toBuffer();
  const cool = await extractDailyPlatePalette(indigo);
  assert.equal(cool.mood, "cool", "indigo plate yields cool mood");
  assert.ok(contrastRatio(cool.ink, cool.paperBg) >= 4.5);
  assert.ok(contrastRatio(cool.accent, cool.paperBg) >= 4.5);
  assert.ok(contrastRatio(cool.skyInk, cool.skyDark) >= 4.5);

  // Bright yellow edge case (hardest WCAG contrast hue on pale paper)
  const yellow = await sharp({ create: { width: 96, height: 96, channels: 3, background: { r: 245, g: 225, b: 60 } } }).png().toBuffer();
  const bright = await extractDailyPlatePalette(yellow);
  assert.ok(contrastRatio(bright.accent, bright.paperBg) >= 4.5, "bright yellow accent darkened to WCAG-AA");

  // Invalid buffer falls back deterministically
  const fallback = await extractDailyPlatePalette(Buffer.from("not-an-image"));
  assert.deepEqual(fallback, DEFAULT_EDITORIAL_PALETTE);
});

test("v3 auditStoryboard enforces tight 60-80s pacing, <= 3.5s hook gate, and expanded generic filler opener rejection", () => {
  const candidates = new Map<string, EvidenceCandidate>([
    [
      "k1",
      {
        key: "k1",
        title: "OpenAI 宣布 GPT-5.2 推理降价 50%",
        body: "OpenAI 今日宣布 GPT-5.2 API 推理价格下调 50%，百万 token 成本降至 1.25 美元。",
        comment: null,
        sourceName: "OpenAI Blog",
        badNews: false,
      },
    ],
  ]);

  const makeBoard = (hookDisplay: string, extraBeats = 0): WechatVideoStoryboard => ({
    schemaVersion: 2,
    visualStyle: "editorial_plate",
    archetype: "big_release_special",
    episodeThesis: "OpenAI 推理价格直接腰斩，倒逼全行业重算算力账。",
    targetDurationSec: 70,
    bgmProfile: { genre: "morning_observatory", bpm: 112, moodArc: "hook -> deep -> cta" },
    cover: {
      eyebrow: "AI 降价潮",
      hookHeadline: "GPT-5.2 降价 50%",
      teaserStrip: "百万 token 降至 1.25 美元",
      entryKey: "k1",
    },
    beats: [
      {
        id: "hook",
        section: "hook",
        type: "cold_open_hook",
        entryKey: "k1",
        kicker: "今日冲击",
        headline: "推理价直接腰斩",
        colorMood: "heat_alert",
        narrationDisplay: hookDisplay,
        narrationSpoken: hookDisplay,
        pronunciationHints: [],
        highlightKeywords: [],
        delivery: { emotion: "hook_punch", pace: "fast", pauseBeforeMs: 120, pauseAfterMs: 240 },
        sfxCue: "impact",
        bgmSection: "intro_sting",
        visualIntent: { kind: "procedural", fallbackGraphic: "stat_poster" },
      },
      {
        id: "lead-1",
        section: "lead",
        type: "kpi_metric",
        entryKey: "k1",
        kicker: "成本腰斩",
        headline: "推理成本降 50%",
        colorMood: "brand_default",
        narrationDisplay: "OpenAI 把 GPT-5.2 API 推理价格直接砍掉 50%，百万 token 成本降到 1.25 美元，中小企业也能放心铺量。",
        narrationSpoken: "OpenAI 把 GPT-5.2 API 推理价格直接砍掉 50%，百万 token 成本降到 1.25 美元，中小企业也能放心铺量。",
        pronunciationHints: [],
        highlightKeywords: ["50%"],
        delivery: { emotion: "authoritative", pace: "medium", pauseBeforeMs: 160, pauseAfterMs: 220 },
        sfxCue: "data_pop",
        bgmSection: "bed_analytical",
        metric: { value: "50%", label: "推理价格降幅", sentiment: "up" },
        visualIntent: { kind: "procedural", fallbackGraphic: "stat_poster" },
      },
      {
        id: "lead-2",
        section: "lead",
        type: "editorial_insight",
        entryKey: "k1",
        kicker: "行业洗牌",
        headline: "套利窗口迅速收窄",
        colorMood: "cool_analytical",
        narrationDisplay: "当旗舰接口的成本跌到这个区间，只靠低价卖壳的小团队基本没有喘息空间。",
        narrationSpoken: "当旗舰接口的成本跌到这个区间，只靠低价卖壳的小团队基本没有喘息空间。",
        pronunciationHints: [],
        highlightKeywords: ["成本"],
        delivery: { emotion: "analytical", pace: "medium", pauseBeforeMs: 160, pauseAfterMs: 220 },
        sfxCue: "whoosh",
        bgmSection: "bed_analytical",
        visualIntent: { kind: "procedural", fallbackGraphic: "quote_frame" },
      },
      ...Array.from({ length: extraBeats }, (_, idx) => ({
        id: `rapid-${idx + 1}`,
        section: "rapid" as const,
        type: "rapid_card" as const,
        entryKey: "k1",
        kicker: `延伸 ${idx + 1}`,
        headline: "推理降价推动落地加速",
        colorMood: "brand_default" as const,
        narrationDisplay:
          "OpenAI 下调推理价格后，大量之前算不过账的实时语音、长文档检索和自动化代理场景都会迅速跨过盈亏平衡线，团队可以把省下的预算直接投入产品体验。",
        narrationSpoken:
          "OpenAI 下调推理价格后，大量之前算不过账的实时语音、长文档检索和自动化代理场景都会迅速跨过盈亏平衡线，团队可以把省下的预算直接投入产品体验。",
        pronunciationHints: [],
        highlightKeywords: ["推理价格"],
        delivery: { emotion: "urgent_brisk" as const, pace: "fast" as const, pauseBeforeMs: 200, pauseAfterMs: 200 },
        sfxCue: "rapid_tick" as const,
        bgmSection: "bed_driving" as const,
        visualIntent: { kind: "procedural" as const, fallbackGraphic: "entity_badge_matrix" as const },
      })),
      {
        id: "closing",
        section: "closing",
        type: "closing_cta",
        entryKey: "k1",
        kicker: "今日一问",
        colorMood: "brand_default",
        narrationDisplay: "推理降价一半后，你最想先重构哪个流程？完整早报和原文出处见评论区，明天见。",
        narrationSpoken: "推理降价一半后，你最想先重构哪个流程？完整早报和原文出处见评论区，明天见。",
        pronunciationHints: [],
        highlightKeywords: ["评论区"],
        delivery: { emotion: "warm_cta", pace: "medium", pauseBeforeMs: 200, pauseAfterMs: 300 },
        sfxCue: "closing_chime",
        bgmSection: "outro_swell",
        cta: { question: "推理降价一半后，你最想先重构哪个流程？", options: ["客服代理", "代码研发"], siteLabel: "e-acc.ai", footerNote: "完整早报见 e-acc.ai" },
        visualIntent: { kind: "procedural", fallbackGraphic: "versus_card" },
      },
    ],
    publishing: {
      debateQuestion: "推理降价一半后，你最想先重构哪个流程？",
      pinnedComment: "评论区说说你的场景，完整早报见 e-acc.ai。",
      hashtags: ["#AI早报", "#人工智能", "#OpenAI"],
      caption: "OpenAI 把 GPT-5.2 推理降价 50%，你会先用在哪？\n#AI早报 #OpenAI",
    },
    meta: {
      curationDecisions: [],
      qualityReport: {
        overallScore: 0,
        dimensions: { hookStrength: 0, insightDensity: 0, audioNaturalness: 0, visualVariety: 0, factGrounding: 0 },
        hardViolations: [],
        warnings: [],
        repairedBeats: [],
        estimatedDurationSec: 70,
      },
      promptVersions: { plan: "v3", storyboard: "v3" },
      receiptIds: [],
    },
  });

  const meta = { date: "2026-12-09", issueNumber: 77, site: "e-acc.ai" };
  const crisp = auditStoryboard(makeBoard("单价砍半，账单就能砍半吗？"), candidates, meta);
  assert.equal(crisp.hardViolations.length, 0);
  assert.equal(crisp.report.dimensions.hookStrength, 20);
  for (const text of ["GPT-5.2 降价 50%", "OpenAI 发布 GPT-5.2"]) {
    const bulletin = auditStoryboard(makeBoard(text), candidates, meta);
    assert.ok(bulletin.violations.some((v) => v.kind === "hook_weak" && v.detail.includes("处境")));
    assert.ok(bulletin.report.dimensions.hookStrength < 20);
  }
  const sensitive = new Map([["k1", { ...candidates.get("k1")!, badNews: true }]]);
  assert.ok(!auditStoryboard(makeBoard("OpenAI 宣布裁员"), sensitive, meta).violations.some((v) => v.kind === "hook_weak"));
  const board = makeBoard("录音还得重听，我付什么钱？");
  assert.equal(auditStoryboard(board, candidates, meta).report.dimensions.hookStrength, 20);
  board.publishing.debateQuestion = "你怎么看？";
  assert.ok(auditStoryboard(board, candidates, meta).violations.some((v) => v.field === "publishing.debateQuestion"));

  // 2. Generic filler opener triggers hard stale_opener
  const filler = auditStoryboard(makeBoard("今天来看看最新AI新闻，非常精彩"), candidates, { date: "2026-12-09", issueNumber: 77, site: "e-acc.ai" });
  assert.ok(filler.hardViolations.some((v) => v.kind === "stale_opener"), "generic filler opener must fail stale_opener hard gate");
  assert.ok(filler.report.dimensions.hookStrength <= 5);

  // 3. Hook > 4.2s AND missing concrete entity/number/contrast triggers hook_weak warnings + score deductions
  const weakHook = auditStoryboard(makeBoard("这里有一些很特别的新变化，大家听完可能会觉得有点意思"), candidates, { date: "2026-12-09", issueNumber: 77, site: "e-acc.ai" });
  const weakIssues = weakHook.violations.filter((v) => v.kind === "hook_weak");
  assert.equal(weakIssues.length, 2, "expected both duration (>4.2s) and missing-signal hook_weak warnings");
  assert.ok(weakHook.report.dimensions.hookStrength <= 9, `expected hookStrength <= 9, got ${weakHook.report.dimensions.hookStrength}`);

  // 4. Bloated episode (> 95s) triggers pacing_warning and deducts audioNaturalness vs a tight 60-80s baseline
  const tightBaseline = auditStoryboard(makeBoard("GPT-5.2 降价 50%", 2), candidates, { date: "2026-12-09", issueNumber: 77, site: "e-acc.ai" });
  const longAudit = auditStoryboard(makeBoard("GPT-5.2 降价 50%", 6), candidates, { date: "2026-12-09", issueNumber: 77, site: "e-acc.ai" });
  assert.ok(tightBaseline.report.estimatedDurationSec >= 45 && tightBaseline.report.estimatedDurationSec <= 95, `expected tight baseline 45..95s, got ${tightBaseline.report.estimatedDurationSec}`);
  assert.ok(longAudit.report.estimatedDurationSec > 95, `expected > 95s, got ${longAudit.report.estimatedDurationSec}`);
  assert.ok(longAudit.violations.some((v) => v.kind === "pacing_warning"), "expected pacing_warning above 95s");
  assert.ok(longAudit.report.dimensions.audioNaturalness < tightBaseline.report.dimensions.audioNaturalness);
});

test("v3 extractFactCheckClaims & buildPlatformPublishPack produce red-flag checklist and 6-platform copy pack", async () => {
  const sources = new Map<string, EvidenceCandidate>([
    [
      "s1",
      {
        key: "s1",
        title: "OpenAI 宣布 GPT-5.2 推理降价 50%，估值 1 亿美元的对手受冲击",
        body: "OpenAI 宣布 GPT-5.2 API 推理成本下调 50%，百万 token 成本降至 $1.25；去年估值 $100M 的竞品宣布裁撤部分线路。",
        comment: null,
        sourceName: "OpenAI Blog",
        badNews: false,
      },
    ],
    [
      "s2",
      {
        key: "s2",
        title: "微软开源 Freehand 支持 128GB 本地部署，评测达 71.8%",
        body: "微软亚洲研究院开源 Freehand 框架，在 128GB 内存上跑出 71.8% 准确率。",
        comment: null,
        sourceName: "Microsoft Research",
        badNews: false,
      },
    ],
  ]);

  const storyboard: WechatVideoStoryboard = {
    schemaVersion: 2,
    visualStyle: "editorial_plate",
    archetype: "big_release_special",
    episodeThesis: "算力价格腰斩叠加极简开源框架反超，AI 落地门槛正在加速归零。",
    targetDurationSec: 68,
    bgmProfile: { genre: "morning_observatory", bpm: 110, moodArc: "hook -> lead -> rapid -> cta" },
    cover: {
      eyebrow: "AI 降价潮",
      hookHeadline: "GPT-5.2 降价 50%，百万 token 只要 1.25 美元",
      teaserStrip: "微软开源 Freehand 71.8% 反超",
      entryKey: "s1",
    },
    beats: [
      {
        id: "hook",
        section: "hook",
        type: "cold_open_hook",
        entryKey: "s1",
        kicker: "今日冲击",
        headline: "GPT-5.2 价格腰斩",
        colorMood: "heat_alert",
        narrationDisplay: "今天 OpenAI 把 GPT-5.2 降价 50%，估值 1 亿美元的对手急了。",
        narrationSpoken: "今天 OpenAI 把 GPT-5.2 降价 50%，估值一亿美元的对手急了。",
        pronunciationHints: [],
        highlightKeywords: ["50%"],
        delivery: { emotion: "hook_punch", pace: "fast", pauseBeforeMs: 120, pauseAfterMs: 240 },
        sfxCue: "impact",
        bgmSection: "intro_sting",
        visualIntent: { kind: "procedural", fallbackGraphic: "stat_poster" },
      },
      {
        id: "lead-1",
        section: "lead",
        type: "kpi_metric",
        entryKey: "s1",
        kicker: "成本腰斩",
        headline: "百万 token 降至 1.25 美元",
        colorMood: "brand_default",
        narrationDisplay: "OpenAI 刚刚把 GPT-5.2 推理降价 50%，拿下全球第一性价比，顺手抢跑 Claude 9.9，还退还 999 美元。",
        narrationSpoken: "OpenAI 刚刚把 GPT-5.2 推理降价 50%，拿下全球第一性价比，顺手抢跑 Claude 9.9，还退还 999 美元。",
        pronunciationHints: [],
        highlightKeywords: ["50%"],
        delivery: { emotion: "authoritative", pace: "medium", pauseBeforeMs: 160, pauseAfterMs: 220 },
        sfxCue: "data_pop",
        bgmSection: "bed_analytical",
        metric: { value: "50%", label: "推理降价", sentiment: "up" },
        visualIntent: { kind: "procedural", fallbackGraphic: "stat_poster" },
      },
      {
        id: "rapid-1",
        section: "rapid",
        type: "rapid_card",
        entryKey: "s2",
        kicker: "极简开源",
        headline: "Freehand 71.8% 反超",
        colorMood: "cool_analytical",
        narrationDisplay: "微软开源极简框架 Freehand，128GB 内存本地跑出 71.8% 准确率，小团队直接省掉大集群。",
        narrationSpoken: "微软开源极简框架 Freehand，128GB 内存本地跑出 71.8% 准确率，小团队直接省掉大集群。",
        pronunciationHints: [],
        highlightKeywords: ["71.8%"],
        delivery: { emotion: "urgent_brisk", pace: "fast", pauseBeforeMs: 180, pauseAfterMs: 200 },
        sfxCue: "rapid_tick",
        bgmSection: "bed_driving",
        visualIntent: { kind: "procedural", fallbackGraphic: "entity_badge_matrix" },
      },
      {
        id: "closing",
        section: "closing",
        type: "closing_cta",
        entryKey: "s1",
        kicker: "今日一问",
        colorMood: "brand_default",
        narrationDisplay: "推理降价一半后你会转向闭源接口还是继续开源本地部署？评论区见。",
        narrationSpoken: "推理降价一半后你会转向闭源接口还是继续开源本地部署？评论区见。",
        pronunciationHints: [],
        highlightKeywords: ["评论区"],
        delivery: { emotion: "warm_cta", pace: "medium", pauseBeforeMs: 200, pauseAfterMs: 300 },
        sfxCue: "closing_chime",
        bgmSection: "outro_swell",
        cta: { question: "你会选降价闭源接口还是开源本地部署？", options: ["闭源降价", "开源本地"], siteLabel: "e-acc.ai", footerNote: "完整早报见 e-acc.ai" },
        visualIntent: { kind: "procedural", fallbackGraphic: "versus_card" },
      },
    ],
    publishing: {
      debateQuestion: "你会选降价闭源接口还是开源本地部署？",
      pinnedComment: "评论区投票！完整早报与同款每日 4K 壁纸见 e-acc.ai 邮件订阅。",
      hashtags: ["#AI早报", "#人工智能", "#OpenAI", "#微软开源"],
      caption: "GPT-5.2 降价 50%，开源 Freehand 71.8% 反超，你怎么选？\n#AI早报 #OpenAI",
    },
    meta: {
      curationDecisions: [],
      qualityReport: {
        overallScore: 90,
        dimensions: { hookStrength: 20, insightDensity: 22, audioNaturalness: 20, visualVariety: 15, factGrounding: 13 },
        hardViolations: [],
        warnings: [],
        repairedBeats: [],
        estimatedDurationSec: 68,
      },
      promptVersions: { plan: "v3", storyboard: "v3" },
      receiptIds: [],
    },
  };

  // 1. 5-second Fact-Check Extractor
  const fc = extractFactCheckClaims(storyboard, sources);
  assert.equal(fc.hasRedFlags, true);
  assert.ok(fc.needsReviewCount >= 3, `expected >= 3 red flags, got ${fc.needsReviewCount}`);
  assert.ok(fc.checkTimeCount >= 2, `expected >= 2 time checks (今天/刚刚), got ${fc.checkTimeCount}`);
  assert.ok(fc.verifiedCount >= 4, `expected >= 4 verified claims (GPT-5.2/50%/1 亿美元/128GB/71.8%), got ${fc.verifiedCount}`);
  // Red flags sorted first for 5-second visual scanning
  assert.equal(fc.claims[0]?.status, "needs_review");
  assert.ok(fc.claims.some((c) => c.category === "currency" && c.claim.includes("999") && c.status === "needs_review"));
  assert.ok(fc.claims.some((c) => c.category === "version" && c.claim.includes("Claude 9.9") && c.status === "needs_review"));
  assert.ok(fc.claims.some((c) => c.category === "superlative" && c.claim === "全球第一" && c.status === "needs_review"));
  assert.ok(fc.claims.some((c) => c.category === "time" && c.claim === "刚刚" && c.status === "check_time"));
  assert.ok(fc.claims.some((c) => c.category === "number" && c.claim === "71.8%" && c.status === "verified"));
  assert.ok(fc.claims.some((c) => c.category === "version" && c.claim === "GPT-5.2" && c.status === "verified"));
  const changed = structuredClone(storyboard);
  changed.beats[0]!.subline = "71.8%";
  changed.beats[1]!.sourceEvidence = { domain: "example.org", sourceName: "测试", firstParty: true, highlightExcerpt: "25 美元" };
  changed.beats[2]!.bullets = ["1.8%", "71.9%", "28GB"];
  changed.publishing.pinnedComment = "GPT-5.21";
  const review = extractFactCheckClaims(changed, sources);
  for (const claim of ["71.8%", "25 美元", "1.8%", "71.9%", "28GB", "GPT-5.21"]) {
    assert.ok(review.claims.some((c) => c.claim === claim && c.status === "needs_review"), claim);
  }
  assert.ok(fc.claims.some((c) => c.claim === "一半" && c.status === "verified"));
  const fcMd = formatFactCheckMarkdown(fc);
  assert.match(fcMd, /🔴 待复核/);
  assert.match(fcMd, /🟡 核对时效/);
  assert.match(fcMd, /🟢 来源有匹配/);

  // 2. One-Fish-Many-Eats Multi-Platform Publish Pack with exact custom beatTimings
  const pack = buildPlatformPublishPack(storyboard, {
    date: "2026-12-09",
    issueNumber: 77,
    site: "e-acc.ai",
    siteUrl: "https://e-acc.ai",
    sourceItems: sources,
    beatTimings: [
      { beatId: "hook", start: 0, end: 3.4 },
      { beatId: "lead-1", start: 3.4, end: 24.8 },
      { beatId: "rapid-1", start: 24.8, end: 46.2 },
      { beatId: "closing", start: 46.2, end: 64.0 },
    ],
  });

  assert.equal(pack.dailyUrl, "https://e-acc.ai/daily/2026-12-09");
  assert.equal(pack.estimatedDurationSec, 64);
  assert.equal(pack.chapters[0]?.time, "00:00");
  assert.equal(pack.chapters[1]?.time, "00:03");
  assert.equal(pack.chapters[2]?.time, "00:25");
  assert.equal(pack.chapters[3]?.time, "00:46");
  assert.ok(Array.from(pack.platforms.wechatChannels.shortTitle).length <= 16, "WeChat Channels shortTitle <= 16 chars");
  assert.ok(Array.from(pack.platforms.xiaohongshu.title).length <= 20, "Xiaohongshu title <= 20 chars");
  assert.ok(Array.from(pack.platforms.bilibili.title).length <= 80);
  assert.ok(Array.from(pack.platforms.youtube.title).length <= 100);
  assert.match(pack.platforms.bilibili.description, /00:00/);
  assert.match(pack.platforms.youtube.description, /Chapters:/);
  assert.match(pack.platforms.x.tweet, /https:\/\/e-acc\.ai\/daily\/2026-12-09/);
  assert.ok(pack.platforms.x.thread.length >= 3);
  assert.ok(pack.platforms.douyin.caption.length > 20);

  const md = formatPublishPackMarkdown(pack);
  assert.match(md, /5 秒事实核查红旗清单/);
  assert.match(md, /1\. 视频号/);
  assert.match(md, /2\. X \/ Twitter/);
  assert.match(md, /3\. 小红书/);
  assert.match(md, /4\. B站/);
  assert.match(md, /5\. YouTube/);
  assert.match(md, /6\. 抖音/);

  // 3. writePublishPackArtifacts emits all 3 files cleanly
  const tmpDir = await mkdtemp(path.join(tmpdir(), "eacc-pack-test-"));
  try {
    const spec: WechatVideoRenderSpec = {
      ...storyboard,
      date: "2026-12-09",
      issueNumber: 77,
      theme: "amber",
      site: "e-acc.ai",
      stories: [],
    };
    const timing = estimateStoryboardTiming(spec.beats);
    for (const aspect of ["9:16", "16:9"] as const) {
      const render = () => renderVideoCompositionHtml(spec, timing, { aspect, fonts: { sans400: "", sans700: "" } });
      const metric = spec.beats[1]!.metric!;
      assert.doesNotMatch(render(), /指标序列 /);
      metric.series = [18, 25, 50];
      assert.match(render(), /指标序列 18、25、50/);
      delete metric.series;
    }
    const written = await writePublishPackArtifacts(tmpDir, spec, { sourceItems: sources });
    spec.factCheck = written.factCheck;
    spec.beats[1]!.subline = "突然涨价 888 美元";
    const edited = await writePublishPackArtifacts(tmpDir, spec);
    assert.ok(edited.factCheck.claims.some((c) => c.claim === "888 美元" && c.status === "needs_review"));
    const packJson = JSON.parse(await readFile(written.publishPackPath, "utf8"));
    const fcJson = JSON.parse(await readFile(written.factCheckPath, "utf8"));
    const packMd = await readFile(written.publishPackMdPath, "utf8");
    assert.equal(packJson.issueNumber, 77);
    assert.equal(fcJson.hasRedFlags, true);
    assert.match(packMd, /多平台发布包/);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("v3 primary article visual harvester enforces SSRF guards and cleans og:image/twitter:image HTML extraction", async () => {
  // SSRF IP guards
  for (const blockedIp of [
    "127.0.0.1",
    "10.0.0.1",
    "172.16.5.10",
    "192.168.1.100",
    "169.254.169.254",
    "100.64.1.2",
    "0.0.0.0",
    "::1",
    "fe80::1",
    "fc00::1",
    "::ffff:127.0.0.1",
  ]) {
    assert.equal(isPrivateOrReservedIp(blockedIp), true, `${blockedIp} must be blocked`);
  }
  assert.equal(isPrivateOrReservedIp("93.184.216.34"), false);
  assert.equal(await isSafePublicUrl("http://127.0.0.1:8080/secret"), null);
  assert.equal(await isSafePublicUrl("http://169.254.169.254/latest/meta-data/"), null);
  assert.equal(await isSafePublicUrl("http://localhost:3000/admin"), null);
  assert.equal(await isSafePublicUrl("file:///etc/passwd"), null);
  assert.ok(await isSafePublicUrl("https://93.184.216.34/article"));

  // HTML extraction & junk filtering
  const goodHtml = `<html><head>
    <meta content="/assets/hero.jpg?w=1200&amp;q=85" property="og:image">
    <meta property="og:image:alt" content="Hero benchmark chart">
  </head><body></body></html>`;
  assert.deepEqual(extractOgImageFromHtml(goodHtml, "https://example.org/blog/post"), {
    url: "https://example.org/assets/hero.jpg?w=1200&q=85",
    alt: "Hero benchmark chart",
  });

  // Falls back from junk SVG og:image to clean twitter:image
  const fallbackHtml = `<html><head>
    <meta property="og:image" content="https://example.org/static/favicon.svg">
    <meta name="twitter:image" content="https://cdn.example.org/cards/launch-2026.webp">
  </head></html>`;
  assert.deepEqual(extractOgImageFromHtml(fallbackHtml, "https://example.org/post"), {
    url: "https://cdn.example.org/cards/launch-2026.webp",
    alt: null,
  });

  // Rejects icon/logo/pixel-only pages
  const junkHtml = `<html><head>
    <meta property="og:image" content="https://example.org/img/logo.png">
    <meta name="twitter:image" content="data:image/png;base64,iVBORw0KGgo=">
  </head></html>`;
  assert.equal(extractOgImageFromHtml(junkHtml, "https://example.org/post"), null);
});

test("compressed voice alignment keeps each subtitle visible on its own track interval", () => {
  const text = "这个语音模型能在笔记本上离线运行，支持多种语言，还能标记时间。";
  const { clips } = buildBeatSubtitles({
    beatId: "lead", displayText: text, spokenText: text, words: [[text, 0, 0.3]], pronunciationHints: [],
    highlightKeywords: [], beatStartSec: 2, spokenDurationSec: 0.3, maxEndSec: 2.5, maxEm: 7,
  });
  assert.ok(clips.length > 2);
  const srt = formatSubtitlesSrt(clips);
  assert.match(srt, /^1\n00:00:02,000 --> /);
  assert.equal(srt.trim().split("\n\n").length, clips.length);
  for (const [i, clip] of clips.entries()) {
    assert.ok(clip.start >= (clips[i - 1]?.end ?? 2) && clip.end > clip.start && clip.end <= 2.500001);
    assert.ok(clip.tokens.every((t) => t.at >= clip.start && t.at < clip.end));
  }
});

test("review uses measured pauses, samples every beat and flags incomplete checks", () => {
  const beats = Array.from({ length: 9 }, (_, i) => ({
    id: String(i), beatId: String(i), type: "", start: i * 10, end: i * 10 + 10, audioStart: i * 10 + 0.1, audioEnd: i * 10 + 9,
  }));
  const moments = pickKeyMoments(beats, 90, 9);
  assert.ok(beats.every((b) => moments.some((m) => m.t >= b.start && m.t < b.end)));
  assert.match(reviewPacing(beats, 90).warnings.join(" "), /开场/);
  assert.equal(reviewPacing(beats, 96).warnings.length, 2);
  const artifacts = {
    dir: ".", date: "2026-12-08", videoPath: "video.mp4", cover3x4Path: "cover.png", cover9x16Path: null,
    caption: "早报", shortTitle: "早报", pinnedComment: "", checkText: "没有发现问题。",
    metrics: { qualityScore: 100, durationSec: 75, visualQa: { ok: true }, factCheck: { needsReview: 0 }, qaWarnings: [] },
  };
  assert.equal(evaluatePublishGate("dry-run", artifacts).passed, true);
  assert.equal(evaluatePublishGate("dry-run", { ...artifacts, checkText: "" }).passed, false);
  artifacts.metrics.factCheck.needsReview++;
  assert.equal(evaluatePublishGate("dry-run", artifacts).passed, false);
});

test("sanitizeWechatShortTitle enforces WeChat Channels whitelist, natural decimals, and 6-16 char bounds", () => {
  const allowedRe = /^[0-9A-Za-z\u4e00-\u9fff 《》“”：:+？%℃]+$/u;
  const cases: Array<[string, string | undefined, string]> = [
    ["GPT-6.3 提速不涨价，对手却踩刹车", "2026-12-12", "GPT6点3 提速不涨价"],
    ["Cohere 450M 开源语音，笔记本离线跑！", "2026-12-08", "Cohere 450M 开源语音"],
    ["450M模型：速度+40%，成本降3.5倍！", "2026-12-08", "450M模型：速度+40%"],
    ["「OpenAI」发布《新模型》？", "2026-12-10", "“OpenAI”发布《新模型》？"],
    ["GPT-5", "2026-12-12", "AI早报 GPT5"],
    ["", "2026-12-12", "AI早报 12月12日"],
    ["视频一秒0.01元，降价715×！", "2026-12-10", "视频一秒0点01元 降价715倍"],
  ];

  for (const [raw, date, expected] of cases) {
    const out = sanitizeWechatShortTitle(raw, date);
    assert.equal(out, expected, `raw=${raw}`);
    const len = Array.from(out).length;
    assert.ok(len >= 6 && len <= 16, `expected 6..16 chars, got ${len}: "${out}"`);
    assert.match(out, allowedRe, `disallowed char remained in "${out}"`);
  }
});

test("detectAuthTextBlock recognizes WeChat multi-device kick-out login modal and ignores normal form text", () => {
  assert.match(
    detectAuthTextBlock("账号已在其他设备登录\n使用手机微信扫码或 PC 微信重新登录") ?? "",
    /其他设备登录/,
  );
  assert.match(detectAuthTextBlock("使用手机微信扫码或 PC 微信重新登录") ?? "", /微信扫码登录/);
  assert.match(detectAuthTextBlock("安全验证 请拖动下方滑块") ?? "", /安全验证/);
  assert.equal(detectAuthTextBlock("视频描述 短标题 位置 声明原创 保存草稿 发表"), null);
});

test("resolveOriginalDeclarationConfig enables creator original declaration by default with 科技 category fallback", () => {
  const def = resolveOriginalDeclarationConfig({});
  assert.equal(def.enabled, true);
  assert.equal(def.originalType, "科技");
  assert.equal(def.fallbackTypes[0], "科技");
  assert.ok(def.fallbackTypes.includes("知识"));

  const custom = resolveOriginalDeclarationConfig({
    WECHAT_VIDEO_DECLARE_ORIGINAL: "true",
    WECHAT_VIDEO_ORIGINAL_TYPE: "知识科普",
  });
  assert.equal(custom.enabled, true);
  assert.equal(custom.originalType, "知识科普");
  assert.equal(custom.fallbackTypes[0], "知识科普");

  assert.equal(resolveOriginalDeclarationConfig({ WECHAT_VIDEO_DECLARE_ORIGINAL: "false" }).enabled, false);
  assert.equal(resolveOriginalDeclarationConfig({ WECHAT_VIDEO_DECLARE_ORIGINAL: "0" }).enabled, false);
});

test("resolveHybridTtsProvider prioritizes native Chinese engines and builds proportional word timings", () => {
  assert.equal(resolveHybridTtsProvider({ ELEVENLABS_API_KEY: "k1" }), "elevenlabs");
  assert.equal(resolveHybridTtsProvider({ ELEVENLABS_API_KEY: "k1", MINIMAX_API_KEY: "k2" }), "minimax");
  assert.equal(
    resolveHybridTtsProvider({ ELEVENLABS_API_KEY: "k1", MINIMAX_API_KEY: "k2", VOLCENGINE_TTS_API_KEY: "k3" }),
    "volcengine",
  );
  assert.equal(
    resolveHybridTtsProvider({ ELEVENLABS_API_KEY: "k1", VOLCENGINE_TTS_API_KEY: "k3", VOLCENGINE_ARK_API_KEY: "ark-1" }),
    "ark-seed-audio",
  );
  assert.equal(
    resolveHybridTtsProvider({ WECHAT_VIDEO_TTS_PROVIDER: "minimax", VOLCENGINE_ARK_API_KEY: "ark-1", MINIMAX_API_KEY: "k2" }),
    "minimax",
  );

  const words = buildProportionalWordTimings("视频生成一秒一分钱，Nano Banana 3 来了！", 4.0);
  assert.ok(words.length >= 10);
  assert.ok(words.some(([w]) => w === "Nano"));
  assert.ok(words.every(([, s, e]) => s >= 0 && e >= s && e <= 4.001));
});

test("official e-acc.ai daily-art CSS theme linkage & monochrome plate palette avoid sakura fallback", async () => {
  const sampleHtml = `<section class="deck is-daily-art" data-daily-art="cloud-chamber" style="--daily-art-accent:#535962;--daily-art-ink:#25292d;--daily-art-paper:#f3f4f5;--daily-art-focus:79%">`;
  const art = extractOfficialDailyArtFromHtml(sampleHtml);
  assert.equal(art.slug, "cloud-chamber");
  assert.equal(art.paper, "#f3f4f5");
  assert.equal(art.ink, "#25292d");
  assert.equal(art.accent, "#535962");
  assert.equal(art.focusPct, 79);

  const cloud = paletteFromOfficialDailyArt({ paper: art.paper!, ink: art.ink!, accent: art.accent! });
  assert.equal(cloud.paperBg, "#F3F4F5");
  assert.equal(cloud.ink, "#25292D");
  assert.equal(cloud.accent, "#535962");
  assert.equal(cloud.mood, "cool");
  assert.ok(contrastRatio(cloud.ink, cloud.paperBg) >= 10);
  assert.ok(contrastRatio(cloud.accent, cloud.paperBg) >= 4.8);
  assert.ok(contrastRatio(cloud.skyInk, cloud.skyDark) >= 10);

  const dunes = paletteFromOfficialDailyArt({ paper: "#fff1d7", ink: "#3c2d1f", accent: "#8b4d20" });
  assert.equal(dunes.paperBg, "#FFF1D7");
  assert.equal(dunes.mood, "warm");
  assert.ok(contrastRatio(dunes.accent, dunes.paperBg) >= 4.8);

  // Pure B&W grayscale photo with contrast -> monochrome silver-slate, NEVER pink DEFAULT_EDITORIAL_PALETTE
  const monoBuf = Buffer.alloc(64 * 64 * 3);
  for (let y = 0; y < 64; y++) {
    const v = y < 32 ? 22 : 210;
    for (let x = 0; x < 64; x++) {
      const idx = (y * 64 + x) * 3;
      monoBuf[idx] = v;
      monoBuf[idx + 1] = v;
      monoBuf[idx + 2] = v;
    }
  }
  const monoPng = await sharp(monoBuf, { raw: { width: 64, height: 64, channels: 3 } }).png().toBuffer();
  const monoPal = await extractDailyPlatePalette(monoPng);
  assert.equal(monoPal.paperBg, MONOCHROME_EDITORIAL_PALETTE.paperBg);
  assert.equal(monoPal.mood, "cool");

  // Reject site icon URLs like qbitai_icon.png during og:image harvesting
  const iconHtml = `<meta property="og:image" content="https://www.qbitai.com/wp-content/uploads/imgs/qbitai_icon.png" />`;
  assert.equal(extractOgImageFromHtml(iconHtml, "https://www.qbitai.com/2026/12/1.html"), null);
});

test("Ark Seed Audio 1.5 defaults to natural calm cadence without reference speed-up", () => {
  assert.equal(ARK_SEED_AUDIO_DEFAULT_REF_TEMPO, 1.0);
  for (const preset of Object.values(ARK_SEED_AUDIO_PRESETS)) {
    assert.ok(!preset.includes("1.25倍"), "preset must not force 1.25x hype tempo");
    assert.ok(!preset.includes("快节奏自媒体"), "preset must avoid hype self-media phrasing");
  }

  const hookPrompt = buildArkSeedAudioPrompt({
    narrationSpoken: "五页证明，人还得写三十五页？",
    emotion: "hook_punch",
    pace: "fast",
    personaDesc: ARK_SEED_AUDIO_PRESETS.clone!,
    hasRefAudio: true,
  });
  assert.ok(hookPrompt.includes("五页证明，人还得写三十五页？"));
  assert.ok(hookPrompt.includes("不要夸张"));
  assert.ok(!hookPrompt.includes("语气上扬干脆"));

  const briskPrompt = buildArkSeedAudioPrompt({
    narrationSpoken: "Gemini Helium 上线 Perplexity。",
    emotion: "urgent_brisk",
    pace: "fast",
    personaDesc: ARK_SEED_AUDIO_PRESETS.clone!,
    hasRefAudio: true,
  });
  assert.ok(!briskPrompt.includes("刚刷到重磅消息"));
  assert.ok(briskPrompt.includes("简洁清晰"));
});

test("Telegram bot routes natural text/photos to Hermes while preserving built-in commands and parses stream-json", () => {
  assert.deepEqual(classifyTelegramMessage({ text: "/status" }), {
    kind: "builtin",
    cmd: "/status",
    argDate: undefined,
  });
  assert.deepEqual(classifyTelegramMessage({ text: "/latest@sac1988_wxchannel_bot 2026-12-20" }), {
    kind: "builtin",
    cmd: "/latest",
    argDate: "2026-12-20",
  });
  assert.deepEqual(classifyTelegramMessage({ text: "/new" }), {
    kind: "builtin",
    cmd: "/new",
    argDate: undefined,
  });
  assert.deepEqual(classifyTelegramMessage({ text: "/stop" }), {
    kind: "builtin",
    cmd: "/stop",
    argDate: undefined,
  });
  assert.deepEqual(classifyTelegramMessage({ text: "/model@sac1988_wxchannel_bot gemini-helium" }), {
    kind: "hermes",
    prompt: "/model gemini-helium",
    hasPhoto: false,
  });
  assert.deepEqual(classifyTelegramMessage({ text: "/usage" }), {
    kind: "hermes",
    prompt: "/usage",
    hasPhoto: false,
  });
  assert.deepEqual(classifyTelegramMessage({ text: "/agent /status" }), {
    kind: "hermes",
    prompt: "/status",
    hasPhoto: false,
  });

  const plainRoute = classifyTelegramMessage({
    text: "帮我看看今天 e-acc 新闻采集有没有失败",
    reply_to_message: { text: "📊 mini 状态：最新一期 2026-12-20" },
  });
  assert.equal(plainRoute.kind, "hermes");
  if (plainRoute.kind === "hermes") {
    assert.equal(plainRoute.hasPhoto, false);
    assert.ok(plainRoute.prompt.includes("引用上一条消息"));
    assert.ok(plainRoute.prompt.includes("帮我看看今天 e-acc 新闻采集有没有失败"));
  }

  const photoRoute = classifyTelegramMessage({
    photo: [{ file_id: "abc123", width: 800, height: 600 }],
  });
  assert.equal(photoRoute.kind, "hermes");
  if (photoRoute.kind === "hermes") {
    assert.equal(photoRoute.hasPhoto, true);
    assert.ok(photoRoute.prompt.length > 0);
  }

  const explicitAgent = classifyTelegramMessage({ text: "/agent 查一下磁盘占用" });
  assert.deepEqual(explicitAgent, {
    kind: "hermes",
    prompt: "查一下磁盘占用",
    hasPhoto: false,
  });

  const cfg = resolveHermesBridgeConfig({
    HERMES_BIN: "/Users/thin/.local/bin/hermes",
    HERMES_WORKDIR: "/tmp/work",
    HERMES_RUN_BUDGET_SEC: "240",
    HERMES_PRELOAD_SKILLS: "eacc-ops",
  });
  const args = buildHermesChatArgs(cfg, { sessionId: "local-abc" });
  assert.ok(args.includes("--query-file") && args.includes("-"));
  assert.ok(args.includes("--format") && args.includes("stream-json"));
  assert.ok(args.includes("--resume") && args.includes("local-abc"));
  assert.ok(args.includes("--skills") && args.includes("eacc-ops"));
  assert.ok(!args.includes("--run-budget"), "Hermes Gateway rejects --run-budget");
  assert.ok(!args.includes("--source"), "Hermes Gateway rejects --source telegram");
  assert.ok(!args.includes("--image"), "Hermes Gateway rejects --image");

  const imgPrompt = formatHermesPromptWithImage("这是什么", "/tmp/a.jpg");
  assert.ok(imgPrompt.includes("/tmp/a.jpg") && imgPrompt.includes("这是什么"));
  assert.equal(formatHermesPromptWithImage("纯文本", null), "纯文本");

  const sampleOut = [
    JSON.stringify({ type: "system", subtype: "init", model: "", session_id: "" }),
    "Session: local-57f4535722dd936a",
    JSON.stringify({ type: "tool_use", name: "terminal", tool_call_id: "call_1", input: { command: "uname -m" } }),
    JSON.stringify({ type: "tool_result", name: "terminal", tool_call_id: "call_1", output: "arm64" }),
    JSON.stringify({ type: "text", text: "\n\narm64" }),
    JSON.stringify({ type: "result", session_id: "local-57f4535722dd936a", exit_code: 0, text: "arm64", duration_ms: 9627 }),
    "",
    "session_id: local-57f4535722dd936a",
  ].join("\n");
  const parsed = parseHermesStreamOutput(sampleOut);
  assert.equal(parsed.sessionId, "local-57f4535722dd936a");
  assert.equal(parsed.text, "arm64");
  assert.equal(parsed.exitCode, 0);
  assert.deepEqual(parsed.toolsUsed, ["terminal"]);
  assert.equal(parsed.durationMs, 9627);

  assert.equal(
    isStaleHermesSessionError("Error: session local-dead not found", {
      sessionId: null,
      text: "",
      exitCode: 1,
      toolsUsed: [],
      durationMs: null,
      error: null,
    }),
    true,
  );
  assert.equal(redactSecrets("token=bot123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ1234"), "token=bot<REDACTED>");
});
