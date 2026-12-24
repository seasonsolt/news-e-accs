import { gate, stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { after, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { POLICY } from "@aihot/site";
import { invalidateModelCache } from "@aihot/backend/editorial/models";
import { selectChartCandidateImages } from "@aihot/backend/events/chart-extract";
import { imageCacheFile } from "@aihot/backend/media/cache";
import { pickRepresentative, representativePriority } from "@aihot/backend/publication/representative";
import { loadTimeline } from "@aihot/backend/publication/timeline";
import { loadEarlierItem } from "@aihot/backend/publication/earlier";
import { loadStoryFollowups } from "@aihot/backend/publication/followups";
import { loadGroupReports } from "@aihot/backend/publication/groups";
import { loadItemDetail, shortQuote } from "@aihot/backend/publication/detail";
import { itemAvailability } from "@aihot/backend/publication/availability";
import { loadStoryDetail, v1HotTopics, v1Story } from "@aihot/backend/publication/stories";
import { candidates } from "@aihot/backend/reports/edition";
import { composeStoryDigest, DIGEST_PROMPT_VERSION, DIGEST_SAMPLING, DIGEST_SYSTEM, DigestSchema, extractHtmlTables, normalizeStoryBrief } from "@aihot/backend/events/digest";
import { chatJson } from "@aihot/backend/providers/llm";
import { computeHotRanking } from "@aihot/backend/events/hot";
import { detachFromFact, moveToFact, rewriteStoryDigest } from "@aihot/backend/events/corrections";
import { overrideFields, setVisibility } from "@aihot/backend/admin/content";
import { getBoss, QUEUES, stopBoss } from "@aihot/backend/jobs/queue";
import { republishSource } from "@aihot/backend/publication/publish";
import { latestHotRanking } from "@aihot/backend/publication/hot";
import { storyTexts } from "@aihot/backend/publication/story-text";

const key = `evidence-${tag()}`;
const now = new Date();
const at = (hours: number) => new Date(+now - hours * 3600_000);
let digestPrompt = "";
let digestHold: { entered: ReturnType<typeof gate<void>>; release: ReturnType<typeof gate<void>> } | null = null;
const provider = await stub(async (_hit, req) => {
  digestPrompt = JSON.parse(req.body).messages[1].content;
  if (digestHold) {
    const hold = digestHold;
    digestHold = null;
    hold.entered.open();
    await hold.release.promise;
  }
  return { id: "local", choices: [{ message: { content: JSON.stringify({ title: "OpenAI releases Dots", digest: "Dots conversations are available, but autonomous tasks still consume usage.", latest: "An unrelated model-generated latest development must not be used" }) } }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } };
});
process.env.DEEPSEEK_BASE_URL = `${provider.url}/v1`;
process.env.DEEPSEEK_API_KEY = "test-key";
after(async () => { await provider.close(); await stopBoss(); await closeDb(); });

async function source(suffix: string, tier: string, owner: string | null = null, role: string | null = null) {
  const id = `${key}-${suffix}`;
  await sql`INSERT INTO sources (id,name,kind,tier,participation_mode,owner_entity_id,config,first_party,next_fetch_at)
    VALUES (${id},${suffix},'rss',${tier},'editorial',${owner},${sql.json(role ? { publisherRole: role } : {})},${tier !== 'T1'},'2100-01-01')`;
  return id;
}
async function story(title = "OpenAI 发布 Dots") {
  const [s] = await sql`INSERT INTO stories (public_id,title,first_report_at,latest_at,latest) VALUES (${randomUUID()},${title},${at(100)},${at(0)},'错误的生成进展') RETURNING id, public_id`;
  const [f] = await sql`INSERT INTO facts (public_id,story_id,title,subject,action,object,conditions)
    VALUES (${`f-${randomUUID()}`},${s!.id},${title},'OpenAI','发布','Dots','自主执行任务消耗额度') RETURNING id, public_id`;
  return { storyId: Number(s!.id), storyPublicId: s!.public_id as string, factId: Number(f!.id), factPublicId: f!.public_id as string };
}
async function report(sourceId: string, group: Awaited<ReturnType<typeof story>>, opts: { title: string; hours: number; selected?: boolean; score?: number; role?: string }) {
  const id = `${key}-${randomUUID()}`;
  const date = at(opts.hours);
  await sql`INSERT INTO articles (id,source_id,identity_key,url,title,timeline_at,discovered_at,published_at)
    VALUES (${id},${sourceId},${id},${`https://example.org/${id}`},${opts.title},${date},${date},${date})`;
  const [a] = await sql`INSERT INTO analyses (article_id,input_revision,origin,relevance,title_zh,summary_zh,score,selected,output)
    VALUES (${id},1,'rule','pass',${opts.title},${opts.title},${opts.score ?? 70},${opts.selected ?? true},
      ${sql.json({ fact: { evidence: "Tasks consume usage.", conditions: [{ text: "自主任务消耗额度", quote: "Tasks consume usage." }] } })}) RETURNING id`;
  await sql`INSERT INTO publications (article_id,analysis_id,source_id,title,summary,url,channel,first_party,timeline_at,discovered_at,published_at,sort_at,
    story_id,fact_id,selected,eligible,visible_after,tags,body_mode,score)
    VALUES (${id},${a!.id},${sourceId},${opts.title},${opts.title},${`https://example.org/${id}`},'news',true,${date},${date},${date},${date},
    ${group.storyId},${group.factId},${opts.selected ?? true},true,${date},${[key]},'full',${opts.score ?? 70})`;
  await sql`INSERT INTO fact_articles (fact_id,article_id,role,evidence) VALUES (${group.factId},${id},${opts.role ?? 'report'},'Tasks consume usage.')`;
  return id;
}

test("source tier and event ownership are separate; mentions of an entity do not establish authority", () => {
  const row = { body_mode: "full" as const, score: 70, timeline_at: now, source_tier: "T2", publisher_role: null, owner_entity_id: null, fact_subject: "OpenAI" };
  const org = { ...row, source_tier: "T1_5", publisher_role: "organization", owner_entity_id: "openai", score: 60 };
  const person = { ...org, publisher_role: "person", score: 90 };
  assert.equal(pickRepresentative([person, org]), org);
  const first = { ...row, source_tier: "T1", score: 40, first_party: false };
  assert.equal(pickRepresentative([org, first]), first, "T1 does not depend on the first_party flag");
  for (const subject of [null, "Databricks", "OpenAI合作伙伴", "Sam Altman (@sama)"]) {
    assert.equal(representativePriority({ ...org, fact_subject: subject }), 3, String(subject));
  }
  assert.equal(representativePriority({ ...org, fact_subject: "ChatGPT" }), 1, "exact configured product alias");
  assert.equal(representativePriority({ ...org, fact_subject: "OpenAI / Anthropic" }), 1, "explicit co-subject list");
  assert.equal(representativePriority({ ...org, owner_entity_id: "qwen", fact_subject: "Qwen Team" }), 1, "the company under another of its own names");
  assert.equal(representativePriority({ ...org, owner_entity_id: "world-labs", fact_subject: "AMD + World Labs" }), 1);
  assert.equal(representativePriority({ ...org, owner_entity_id: "xai", fact_subject: "SpaceXSI" }), 1, "xAI after its rename to SpaceX Super Intelligence");
  assert.equal(representativePriority({ ...org, owner_entity_id: "xai", fact_subject: "Grok Bot" }), 1, "xAI's agent product");
  assert.equal(representativePriority({ ...org, owner_entity_id: "meta", fact_subject: "Muse" }), 1, "Meta's agent product");
  assert.equal(representativePriority({ ...org, fact_subject: "OpenAI + " }), 3, "incomplete subject list is not evidence");
  assert.equal(representativePriority({ ...org, owner_entity_id: null }), 3);
  assert.equal(representativePriority({ ...org, owner_entity_id: "unregistered-org", fact_subject: "unregistered-org" }), 3, "equal unknown strings are not verified identity");
  assert.equal(representativePriority({ ...org, fact_subject: "OpenAI + unregistered-org" }), 3, "an unrecognized co-subject is not silently accepted");
  assert.equal(representativePriority({ ...row, first_party: true } as typeof row), 3, "the first_party flag never elevates a source");
});

test("mentions cannot choose a timeline origin, anchor, representative, or a latest-progress link", async () => {
  const organization = await source("organization", "T1_5", "openai", "organization");
  const media = await source("media", "T2");
  const t1 = await source("t1", "T1");
  const g = await story();
  const official = await report(organization, g, { title: "Dots 正式发布", hours: 3, score: 65 });
  const latest = await report(media, g, { title: "Dots 后续更新", hours: 2, score: 90 });
  const earlyMention = await report(t1, g, { title: "EARLY ROUNDUP", hours: 90, role: "mention" });
  const lateMention = await report(t1, g, { title: "LATEST ROUNDUP", hours: 1, role: "mention" });
  await report(t1, g, { title: "未入选官网稿", hours: 4, selected: false, score: 30 });
  const q = { channel: "all" as const, category: null, tag: key, now };
  const timeline = await loadTimeline(q);
  const card = timeline.cards.find(c => c.key === `f${g.factId}`)!;
  assert.equal(card.item.id, official);
  assert.equal(card.anchorAt, at(3).toISOString());
  assert.ok(timeline.cards.some(c => c.key === `a${earlyMention}`) && timeline.cards.some(c => c.key === `a${lateMention}`), "a stale mention projection stays an independent selected article");
  assert.equal((await loadStoryFollowups(g.storyPublicId, now))!.items[0]!.representative.id, official);
  const group = await loadGroupReports({ factPublicId: g.factPublicId, channel: "all", category: null, tag: key }, now);
  assert.equal(group?.reports.length, 3, "only primary/report members are same-fact reports");
  const detail = (await loadStoryDetail(g.storyId, now))!;
  assert.equal(detail.developments[0]!.representative.id, official, "unselected T1 cannot enter the selected representative pool");
  assert.equal(detail.firstReportAt, at(4).toISOString());
  assert.deepEqual(detail.latestReport, { id: latest });
  assert.equal(detail.latest, "Dots 后续更新");
  assert.equal(detail.officialReports.length, 1, "only tier T1 has the first-party label");
  assert.equal(detail.developments[0]!.representative.source.firstParty, false);
  assert.ok(!detail.timeline.some((r) => r.id === earlyMention || r.id === lateMention), "a roundup is not one of the event's reports");
  assert.deepEqual(detail.roundups.map((r) => r.id), [lateMention, earlyMention], "roundups that list the event are shown apart, newest first");
  assert.equal(detail.reportCount, detail.timeline.length);
  assert.equal(detail.sourceCount, 3, "organization, media and the unselected t1 report; the roundups add no source");
  assert.equal((await v1Story(g.storyId))!.story.reportCount, detail.reportCount);
  const edition = await candidates(at(100), now);
  assert.equal(edition.find((c) => c.factId === g.factPublicId)?.itemId, official, "report editions use the same authority within their own time window");
  assert.equal(edition.find((c) => c.itemId === official)?.firstParty, false);
  assert.equal(edition.find((c) => c.itemId === earlyMention)?.factId, null, "a related roundup stays independent in reports");
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id=${latest}`;
  const after = (await loadStoryDetail(g.storyId, now))!;
  assert.equal(after.latestReport!.id, official);
  assert.equal(after.latest, "Dots 正式发布");
  assert.equal((await v1Story(g.storyId))!.story.latest, after.latest);
  const firstParty = await loadTimeline({ ...q, channel: "firstParty" });
  assert.ok(!firstParty.cards.some(c => c.item.id === official), "a stale true projection flag cannot put T1_5 into first-party channel");
});

// The saved page counts an event's developments after the star: the other selected facts of the
// item's event, each at its first selected report, as the followups list shows them.
test("availability brings the category and the first times of the event's other developments", async () => {
  const media = await source("availability", "T2");
  const g = await story();
  const saved = await report(media, g, { title: "收藏的报道", hours: 10 });
  await report(media, g, { title: "同一事实的后续报道", hours: 1 });
  const [f] = await sql`INSERT INTO facts (public_id,story_id,title) VALUES (${`f-${randomUUID()}`},${g.storyId},'新进展') RETURNING id`;
  const next = { ...g, factId: Number(f!.id) };
  await report(media, next, { title: "新进展首发", hours: 5 });
  await report(media, next, { title: "新进展跟进", hours: 2 });
  await report(media, next, { title: "未入选的更早报道", hours: 8, selected: false });
  await sql`UPDATE publications SET category = 'ai-models' WHERE article_id = ${saved}`;
  const result = await itemAvailability([saved, "missing-id", "bad id!"], now);
  assert.deepEqual(Object.keys(result).sort(), [saved, "missing-id"].sort(), "malformed ids are dropped");
  assert.equal(result["missing-id"]!.status, "unavailable");
  const item = result[saved]!;
  assert.equal(item.status, "public");
  assert.equal(item.category, "ai-models");
  assert.deepEqual(item.story, { id: g.storyPublicId, developments: [at(5).toISOString()] }, "own fact excluded; a fact dates from its first selected report");
  const into = await story("合并目标");
  await sql`UPDATE stories SET merged_into = ${into.storyId} WHERE id = ${g.storyId}`;
  assert.equal((await itemAvailability([saved], now))[saved]!.story, undefined, "a merged event has no page to send readers to");
});

// A story page leads on to the news before it: another event's, as the lists would show it.
test("an article leads back to the selected news before it, past its own event and what is not public", async () => {
  const media = await source("earlier", "T2");
  const [mine, before, older] = [await story("本事件"), await story("更早的事件"), await story("再早的事件")];
  const here = await report(media, mine, { title: "本条", hours: 30 });
  const previous = await report(media, before, { title: "上一条", hours: 34 });
  const last = await report(media, older, { title: "再上一条", hours: 36 });
  await report(media, await story("未入选"), { title: "未入选", hours: 31, selected: false });
  const [f] = await sql`INSERT INTO facts (public_id,story_id,title) VALUES (${`f-${randomUUID()}`},${mine.storyId},'同事件') RETURNING id`;
  await report(media, { ...mine, factId: Number(f!.id) }, { title: "同一事件的前情", hours: 32 });
  await sql`UPDATE publications SET seat = true WHERE article_id IN (${here}, ${previous}, ${last})`;
  assert.deepEqual((await loadEarlierItem(here, now)).item, { id: previous, title: "上一条", timelineAt: at(34).toISOString() });
  assert.equal((await loadEarlierItem(previous, now)).item?.id, last);
  assert.deepEqual(await loadEarlierItem("missing-id", now), { item: null });
});

// The page shows what analysis already stored: the fact, who the author is, an X post's counts.
test("item detail brings its fact with one short quote, the author's role and X counts at collection", async () => {
  const media = await source("context", "T2");
  const g = await story();
  await sql`UPDATE facts SET occurred_at = '2026-10-14T00:00:00Z' WHERE id = ${g.factId}`;
  const id = await report(media, g, { title: "Dots 发布", hours: 2 });
  await sql`UPDATE analyses SET output = output || '{"authorRole":"principal"}' WHERE article_id = ${id}`;
  const found = await loadItemDetail(id, "zh", now);
  assert.equal(found.kind, "found");
  const d = found.kind === "found" ? found.detail : null;
  assert.deepEqual(d!.fact, { subject: "OpenAI", action: "发布", object: "Dots", occurredAt: "2026-10-14T00:00:00.000Z", quote: "Tasks consume usage.", language: "zh" });
  assert.equal(d!.authorRole, "principal");
  assert.equal(d!.xCounts, null, "a web report has no counts");

  // An X post a site counts as full text is not shown here, nor its evidence quoted; its counts are numbers.
  await sql`UPDATE publications SET channel = 'x', body_mode = 'summary' WHERE article_id = ${id}`;
  await sql`UPDATE articles SET raw = '{"views":23000,"favorite":1200,"retweet":"bad"}' WHERE id = ${id}`;
  await sql`UPDATE analyses SET output = output || '{"authorRole":"observer"}' WHERE article_id = ${id}`;
  const x = await loadItemDetail(id, "zh", now);
  const xd = x.kind === "found" ? x.detail : null;
  assert.equal(xd!.fact!.quote, POLICY.xPostIsFullText ? null : "Tasks consume usage.");
  assert.equal(xd!.authorRole, null, "observers carry no mark");
  assert.deepEqual(xd!.xCounts, { views: 23000, favorite: 1200, retweet: null, reply: null, collectedAt: at(2).toISOString() });

  // A report that is no longer evidence of its fact shows no fact card.
  await sql`UPDATE fact_articles SET role = 'mention' WHERE article_id = ${id}`;
  const mention = await loadItemDetail(id, "zh", now);
  assert.equal(mention.kind === "found" ? mention.detail.fact : undefined, null);
});

test("the fact card quotes one sentence of at most 200 characters", () => {
  assert.equal(shortQuote("  Tasks   consume usage. Later text follows. "), "Tasks consume usage.");
  assert.equal(shortQuote("任务会消耗额度。后面还有。"), "任务会消耗额度。");
  assert.equal(shortQuote("v1.5 ships today"), "v1.5 ships today", "a decimal point does not end the sentence");
  assert.equal(shortQuote(`${"word ".repeat(50)}end.`), null, "a long first sentence is not cut into a misquote");
  assert.equal(shortQuote(null), null);
});

// The detail's group badge and its expanded report list must count the same evidence, even while
// an old projection still points to a fact after a report became a mention or composite.
test("item detail counts the same fact evidence as its expanded group", async () => {
  const s = await source("detail-count", "T1");
  const other = await source("detail-count-other", "T2");
  const g = await story();
  const main = await report(s, g, { title: "事件原始报道", hours: 3 });
  await report(other, g, { title: "事件补充报道", hours: 2 });
  await report(other, g, { title: "只提及该事件", hours: 1, role: "mention" });
  const composite = await report(other, g, { title: "多个事件的综合稿", hours: 1 });
  await sql`UPDATE analyses SET output = output || '{"scope":"composite"}'::jsonb WHERE article_id = ${composite}`;
  const detail = await loadItemDetail(main, "zh", now);
  assert.equal(detail.kind, "found");
  if (detail.kind !== "found") return;
  const expanded = (await loadGroupReports({ factPublicId: g.factPublicId, channel: "all", category: null, tag: null }, now))!;
  assert.equal(expanded.reports.length, 2);
  assert.equal(detail.item.group!.reportCount, expanded.reports.length);
  assert.equal(detail.item.group!.additionalSourceCount, 1);
});

// A newer archive report may remain readable without qualifying as news. It cannot become the
// machine-only latest development while the website points at a different report; archive-only
// stories still need one shared readable fallback.
test("website and machine stories choose the same latest development and archive fallback", async () => {
  const s = await source("latest-scope", "T1");
  const g = await story();
  const news = await report(s, g, { title: "仍然公开的最近进展", hours: 3, selected: false });
  const archive = await report(s, g, { title: "未进入公开列表的近期归档稿", hours: 1, selected: false });
  await sql`UPDATE publications SET eligible = false WHERE article_id = ${archive}`;
  for (const [expectedId, expectedTitle, expectedHours] of [[news, "仍然公开的最近进展", 3], [archive, "未进入公开列表的近期归档稿", 1]] as const) {
    const site = (await loadStoryDetail(g.storyId, now))!;
    const api = (await v1Story(g.storyId))!.story;
    assert.equal(site.latest, expectedTitle);
    assert.equal(site.latestReport!.id, expectedId);
    assert.equal(site.latestAt, at(expectedHours).toISOString());
    assert.equal(api.latest, site.latest);
    assert.equal(api.latestAt, site.latestAt);
    assert.equal(site.reportCount, 2);
    assert.equal(api.reportCount, 2);
    await sql`UPDATE publications SET eligible = false WHERE article_id = ${news}`;
  }
});

test("digest input excludes mentions, preserves scoped conditions, and ignores generated latest", async () => {
  const s = await source("digest", "T1");
  const g = await story();
  const main = await report(s, g, { title: "Dots 任务仍计费用量", hours: 5 });
  const mention = await report(s, g, { title: "MENTION MUST NOT ENTER DIGEST", hours: 1, role: "mention" });
  const composite = await report(s, g, { title: "COMPOSITE WAITING FOR GROUP CLEANUP", hours: 1 });
  await sql`UPDATE analyses SET output=output || '{"scope":"composite"}'::jsonb WHERE article_id=${composite}`;
  assert.equal((await candidates(at(100), now)).find((c) => c.itemId === composite)?.factId, null, "known composites cannot occupy a report's fact before projection repair");
  assert.equal((await composeStoryDigest(g.storyId)).updated, true);
  assert.ok(digestPrompt.includes("Tasks consume usage.") && digestPrompt.includes("自主执行任务消耗额度"));
  assert.ok(!digestPrompt.includes(mention) && !digestPrompt.includes("MENTION MUST NOT ENTER DIGEST"));
  assert.ok(!digestPrompt.includes(composite), "known composite input is excluded before its stale hard membership is cleaned");
  const [stored] = await sql`SELECT latest FROM stories WHERE id=${g.storyId}`;
  assert.equal(stored!.latest, "Dots 任务仍计费用量");
  const calls = provider.hits();
  assert.equal((await composeStoryDigest(g.storyId)).updated, false);
  assert.equal(provider.hits(), calls);
  await sql`UPDATE facts SET conditions='仅自主任务消耗额度，对话不消耗' WHERE id=${g.factId}`;
  assert.equal((await composeStoryDigest(g.storyId)).updated, true, "changed conditions invalidate the saved inputs hash");
  assert.ok(digestPrompt.includes("仅自主任务消耗额度，对话不消耗"));
  const [version] = await sql`SELECT article_ids FROM story_digests WHERE story_id=${g.storyId} ORDER BY version DESC LIMIT 1`;
  assert.deepEqual(version!.article_ids, [main]);
  const remaining = await report(s, g, { title: "保留的后续报道", hours: 2 });
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id=${main}`;
  const publicStory = (await loadStoryDetail(g.storyId, now))!;
  assert.equal(publicStory.digest, null, "a saved digest loses its withdrawn evidence before any model refresh");
  assert.equal(publicStory.latestReport!.id, remaining);
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id IN ${sql([remaining, composite])}`;
  assert.equal(await v1Story(g.storyId), null, "mentions alone cannot supply an event or invent required v1 latest/time fields");
  const beforeClear = provider.hits();
  assert.equal((await composeStoryDigest(g.storyId)).updated, true);
  assert.equal(provider.hits(), beforeClear, "clearing an empty story does not call a model");
  const [cleared] = await sql`SELECT digest, latest FROM stories WHERE id=${g.storyId}`;
  assert.deepEqual({ ...cleared }, { digest: null, latest: null });
});

// A prompt change reaches a story only when its reports change; the rewrite writes it again now, from the
// current reports without the previous digest, and is audited.
test("rewriting a story digest uses the current reports and prompt and is audited", async () => {
  const s = await source("digest-rewrite", "T1");
  const g = await story();
  await report(s, g, { title: "Dots 对话不计费", hours: 3 });
  assert.equal((await composeStoryDigest(g.storyId)).updated, true);
  const calls = provider.hits();
  assert.equal((await composeStoryDigest(g.storyId)).updated, false, "unchanged reports keep the digest");
  assert.equal(provider.hits(), calls);
  const [before] = await sql`SELECT version FROM stories WHERE id=${g.storyId}`;
  const result = await rewriteStoryDigest(g.storyId, "digest prompt changed", "ops-script");
  assert.equal(result.updated, true);
  assert.equal(provider.hits(), calls + 1);
  assert.ok(!digestPrompt.includes("上一版综述"), "a rewrite does not start from the previous digest");
  const [after] = await sql`SELECT version FROM stories WHERE id=${g.storyId}`;
  assert.equal(after!.version, before!.version + 1);
  const [entry] = await sql`SELECT actor, reason, after FROM audit_log WHERE action='story.rewrite-digest' AND subject=${`story:${g.storyId}`}`;
  assert.deepEqual([entry!.actor, entry!.reason, entry!.after.updated], ["ops-script", "digest prompt changed", true]);
  await assert.rejects(rewriteStoryDigest(-1, "missing", "ops-script"), /story not found/);
});

// Recovery failures: restoring identical evidence must restore the saved digest without another
// model request; evidence corrected while withdrawn must be rewritten instead of resurrecting it.
test("a cleared digest recovers from matching saved evidence without another model call", async () => {
  const s = await source("digest-restoration", "T1");
  const g = await story();
  const id = await report(s, g, { title: "可恢复的真实报道", hours: 2, selected: false });
  assert.equal((await composeStoryDigest(g.storyId)).updated, true);
  const original = (await v1Story(g.storyId))!.story.digest;
  const calls = provider.hits();
  await sql`UPDATE publications SET visibility = 'withdrawn' WHERE article_id = ${id}`;
  assert.equal((await composeStoryDigest(g.storyId)).updated, true);
  assert.equal(await v1Story(g.storyId), null);
  await sql`UPDATE publications SET visibility = 'public' WHERE article_id = ${id}`;
  assert.equal((await composeStoryDigest(g.storyId)).updated, true, "restoration cannot be skipped merely because the input hash is unchanged");
  assert.equal((await v1Story(g.storyId))!.story.digest, original);
  assert.equal(provider.hits(), calls, "the matching saved digest is reused without paying again");
  assert.equal((await composeStoryDigest(g.storyId)).updated, false, "the restored projection is idempotent");

  await sql`UPDATE publications SET visibility = 'withdrawn' WHERE article_id = ${id}`;
  await composeStoryDigest(g.storyId);
  await sql`UPDATE publications SET visibility = 'public', summary = '已经更正的资料' WHERE article_id = ${id}`;
  assert.equal((await composeStoryDigest(g.storyId)).updated, true);
  assert.equal(provider.hits(), calls + 1, "changed evidence must generate a corrected digest");
  assert.ok(digestPrompt.includes("已经更正的资料"));
});

// Isolating a source re-derives its reports in the worker (republishSource), outside any editor path
// that queues digests. The events those reports supported must be written again, or their digests stay
// hidden as unsupported for good.
test("a source republish that takes a report off its event queues that event's digest", async () => {
  const leaving = await source("digest-republish-leaving", "T2");
  const staying = await source("digest-republish-staying", "T1");
  const g = await story();
  await report(leaving, g, { title: "将被隔离信源的报道", hours: 2, selected: false });
  await report(staying, g, { title: "仍然公开的报道", hours: 1, selected: false });
  assert.equal((await composeStoryDigest(g.storyId)).updated, true);
  assert.ok((await storyTexts([g.storyId], now)).get(g.storyId)!.digest);
  await getBoss();
  const queued = () => sql`SELECT 1 FROM pgboss.job WHERE name = ${QUEUES.digest} AND singleton_key = ${`story:${g.storyId}`} AND state = 'created'`;
  assert.equal((await queued()).length, 0);

  await sql`UPDATE sources SET participation_mode = 'isolated' WHERE id = ${leaving}`;
  await republishSource(leaving);
  assert.equal((await storyTexts([g.storyId], now)).get(g.storyId)!.digest, null, "the saved digest cites a withdrawn report");
  assert.equal((await queued()).length, 1, "the event's digest is queued");

  assert.equal((await composeStoryDigest(g.storyId)).updated, true); // what the queued job runs
  assert.ok((await storyTexts([g.storyId], now)).get(g.storyId)!.digest, "the rewritten digest stands on the remaining report");
  assert.ok(!digestPrompt.includes("将被隔离信源的报道"));
});

// A digest can outlive its evidence without losing an article id: titles, summaries, source identity,
// times and fact conditions can be corrected. New reports alone must not remove the still-valid
// digest; changed or unlisted evidence must hide it on every read without waiting for another model.
for (const correction of ["title", "summary", "source", "time", "conditions", "evidence", "unlisted"] as const) {
  test(`all story exits hide a digest whose ${correction} input changed`, async () => {
    const s = await source(`read-correction-${correction}`, "T1");
    const g = await story();
    const id = await report(s, g, { title: "旧综述所用报道", hours: 2, selected: false });
    await composeStoryDigest(g.storyId);
    const original = (await v1Story(g.storyId))!.story.digest;
    assert.ok(original);
    await report(s, g, { title: "新抵达而未改变旧证据的报道", hours: 1, selected: false });
    assert.equal((await storyTexts([g.storyId], now)).get(g.storyId)!.digest, original);
    assert.equal((await v1Story(g.storyId))!.story.digest, original);
    if (correction === "title" || correction === "summary") {
      await overrideFields(id, { fields: { [correction]: "已经核实的更正内容" }, reason: "correct evidence", version: 0 }, "test");
    }
    if (correction === "source") await sql`UPDATE sources SET name = '更正后的原发作者' WHERE id = ${s}`;
    if (correction === "time") await sql`UPDATE publications SET published_at = ${at(3)} WHERE article_id = ${id}`;
    if (correction === "conditions") await sql`UPDATE facts SET conditions = '更正后的适用条件' WHERE id = ${g.factId}`;
    if (correction === "evidence") await sql`UPDATE fact_articles SET evidence = 'Corrected source quote.' WHERE article_id = ${id}`;
    if (correction === "unlisted") await sql`UPDATE publications SET eligible = false WHERE article_id = ${id}`;
    const calls = provider.hits();
    const site = (await loadStoryDetail(g.storyId, now))!;
    const api = (await v1Story(g.storyId))!.story;
    const hot = (await storyTexts([g.storyId], now)).get(g.storyId)!;
    for (const [exit, result] of [["site", site], ["v1/agent/mcp", api], ["hot text", hot]] as const) {
      assert.equal(result.digest, null, `${exit} still publishes corrected evidence`);
      assert.equal(result.digestUpdatedAt, null, exit);
    }
    assert.equal(provider.hits(), calls, "public reads never regenerate a digest");
  });
}

// Saved text without a fingerprint or evidence ids cannot establish that its words remain valid.
// A separate imported story summary must not bring the same withdrawn or corrected words back.
for (const proof of ["no-hash", "no-ids", "no-version", "different-text"] as const) {
  test(`story text without ${proof} never republishes unverifiable historical claims`, async () => {
    const s = await source(`missing-proof-${proof}`, "T1");
    const g = await story();
    const id = await report(s, g, { title: "保留的当前报道", hours: 2, selected: false });
    await composeStoryDigest(g.storyId);
    await sql`UPDATE stories SET summary = '无证据的历史事件说明' WHERE id = ${g.storyId}`;
    if (proof === "no-hash") await sql`UPDATE story_digests SET inputs_hash = NULL WHERE story_id = ${g.storyId}`;
    if (proof === "no-ids") await sql`UPDATE story_digests SET article_ids = '{}' WHERE story_id = ${g.storyId}`;
    if (proof === "no-version") await sql`DELETE FROM story_digests WHERE story_id = ${g.storyId}`;
    if (proof === "different-text") await sql`UPDATE stories SET digest = '与有证据版本不一致的旧综述' WHERE id = ${g.storyId}`;
    const calls = provider.hits();
    for (const change of ["unchanged", "corrected", "withdrawn"] as const) {
      if (change === "corrected") await overrideFields(id, { fields: { summary: "更正后的当前摘要" }, reason: "correct historical evidence", version: 0 }, "test");
      if (change === "withdrawn") {
        await report(s, g, { title: "撤稿后仍公开的报道", hours: 1, selected: false });
        await setVisibility(id, { visibility: "withdrawn", reason: "withdraw historical evidence", version: 1 }, "test");
      }
      const site = (await loadStoryDetail(g.storyId, now))!;
      const api = (await v1Story(g.storyId))!.story;
      const hot = (await storyTexts([g.storyId], now)).get(g.storyId)!;
      for (const [exit, result] of [["site", site], ["v1/agent/mcp", api], ["hot", hot]] as const) {
        assert.equal(result.digest, null, `${exit} ${change}`);
        assert.equal(result.digestUpdatedAt, null, `${exit} ${change}`);
      }
      assert.equal(site.summary, null);
      assert.equal(hot.summary, null);
      assert.ok(site.latest && site.excerpt?.text, "current evidence remains readable without old generated text");
    }
    assert.equal(provider.hits(), calls, "verification never calls a model");
  });
}

test("a story summary is visible only while a current public report supports those exact words", async () => {
  const s = await source("summary-evidence", "T1");
  const g = await story();
  const id = await report(s, g, { title: "当前可核实的事实摘要", hours: 2, selected: false });
  await sql`UPDATE stories SET summary = '当前可核实的事实摘要' WHERE id = ${g.storyId}`;
  assert.equal((await storyTexts([g.storyId], now)).get(g.storyId)!.summary, "当前可核实的事实摘要");
  await overrideFields(id, { fields: { summary: "已更正事实摘要" }, reason: "correct supporting report", version: 0 }, "test");
  assert.equal((await storyTexts([g.storyId], now)).get(g.storyId)!.summary, null);
  await sql`UPDATE stories SET summary = '已更正事实摘要' WHERE id = ${g.storyId}`;
  await setVisibility(id, { visibility: "withdrawn", reason: "withdraw supporting report", version: 1 }, "test");
  assert.equal((await storyTexts([g.storyId], now)).get(g.storyId)!.summary, null);
});

test("the hot board shows an event under its own title, linked to the fact most sources report", async () => {
  const s = await source("hot", "T2");
  const official = await source("hot-official", "T1");
  const other = await source("hot-other", "T2");
  const g = await story("OpenAI 发布 Dots");
  const fact = async (title: string) => Number((await sql`INSERT INTO facts (public_id,story_id,title,subject) VALUES (${`f-${randomUUID()}`},${g.storyId},${title},'OpenAI') RETURNING id`)[0]!.id);
  // A leak opens the story and a single follow-up scores highest; the launch is what two sources report.
  const leak = await report(s, { ...g, factId: await fact("OpenAI 常驻助手曝光") }, { title: "发布前的爆料", hours: 30, score: 99 });
  const media = await report(s, g, { title: "Dots 媒体报道", hours: 4, score: 90 });
  const blog = await report(official, g, { title: "Dots 官网发布", hours: 3, score: 60 });
  const followUp = await report(other, { ...g, factId: await fact("ChatGPT Space 新进展") }, { title: "Space 高分报道", hours: 2, score: 99 });
  for (const [i, id] of [leak, media, blog, followUp].entries()) await sql`INSERT INTO story_signals (story_id,article_id,source_id,participant_key,kind,observed_at)
    VALUES (${g.storyId},${id},(SELECT source_id FROM articles WHERE id=${id}),${`${key}-participant-${i}`},'editorial',${at(1)})`;
  await computeHotRanking(now);
  const entry = (await latestHotRanking())!.entries.find(e => e.storyId === g.storyId)!;
  assert.ok(entry);
  assert.equal(entry.title, "OpenAI 发布 Dots");
  assert.equal(entry.representativeItemId, blog, "the launch's first-party report, not the earlier leak or a later high score");
  assert.equal(entry.participantCount, 3, "heat still counts each source once");
  await sql`UPDATE stories SET title='OpenAI 发布常驻智能体 Dots' WHERE id=${g.storyId}`;
  assert.equal((await latestHotRanking())!.entries.find(e => e.storyId === g.storyId)!.title, "OpenAI 发布常驻智能体 Dots", "a retitled event shows at once");
  await sql`UPDATE fact_articles SET role='mention' WHERE article_id=${blog}`;
  assert.ok(!(await latestHotRanking())!.entries.some(e => e.storyId === g.storyId), "regrouped or mention-only representatives leave cached rankings immediately");
});

// A saved ranking's event clock can still point at a withdrawn report. Public hot metadata must use
// the same current evidence as the event page, without waiting for another heat computation.
test("hot exits date latest progress by current event evidence after a withdrawal", async () => {
  const g = await story("同一事件的当前时间");
  const ids: string[] = [];
  for (const [i, hours] of [6, 4, 2].entries()) {
    const s = await source(`hot-clock-${i}`, i === 0 ? "T1" : "T2");
    const id = await report(s, g, { title: `当前进展 ${hours}`, hours });
    ids.push(id);
    await sql`INSERT INTO story_signals (story_id,article_id,source_id,participant_key,kind,observed_at)
      VALUES (${g.storyId},${id},${s},${`source:${s}`},'editorial',${at(hours)})`;
  }
  await computeHotRanking(new Date());
  for (const hours of [2, 4]) {
    const detail = (await loadStoryDetail(g.storyId, now))!;
    const hot = (await v1HotTopics()).items.find((entry) => entry.links.story.endsWith(g.storyPublicId))!;
    const common = (await latestHotRanking())!.entries.find((entry) => entry.storyId === g.storyId)!;
    assert.equal(detail.latestAt, at(hours).toISOString());
    assert.equal(hot.latestAt, detail.latestAt);
    assert.equal(common.latestAt, detail.latestAt, "legacy and site share the same current ranking metadata");
    await sql`UPDATE publications SET visibility = 'withdrawn' WHERE article_id = ${ids[2]!}`;
  }
});

test("an editor moves a report into the fact it repeats: no false development remains and the membership is the editor's", async () => {
  const s = await source("move", "T1");
  const g = await story("OpenAI 发布 GPT-6.1 Sol");
  const launch = await report(s, g, { title: "Sol 官网发布", hours: 6 });
  const [dup] = await sql`INSERT INTO facts (public_id,story_id,title,subject) VALUES (${`f-${randomUUID()}`},${g.storyId},'OpenAI发布GPT-6.1 Sol模型','OpenAI') RETURNING id`;
  const repost = await report(s, { ...g, factId: Number(dup!.id) }, { title: "官方线程里的重复发布", hours: 1 });
  await sql`INSERT INTO story_signals (story_id,article_id,source_id,participant_key,kind,observed_at) VALUES (${g.storyId},${repost},${s},${`source:${s}`},'editorial',${at(1)})`;
  // Moving re-derives the publication from its analysis, which carries no test tag: read the unfiltered timeline.
  const cards = async () => (await loadTimeline({ channel: "all", category: null, tag: null, limit: 40, now: new Date() })).cards.filter(c => [launch, repost].includes(c.item.id));
  assert.equal((await cards()).length, 2);
  assert.deepEqual(await moveToFact(repost, g.factPublicId, "同一次发布的官方重复帖", "test"), { fact: g.factId, story: g.storyId, left: 1 });
  const after = await cards();
  assert.equal(after.length, 1);
  assert.equal(after[0]!.item.id, launch);
  assert.equal(after[0]!.group!.reportCount, 2);
  assert.deepEqual([...await sql`SELECT fact_id, role, manual, evidence FROM fact_articles WHERE article_id=${repost}`].map(r => ({ ...r, fact_id: Number(r.fact_id) })),
    [{ fact_id: g.factId, role: "report", manual: true, evidence: "Tasks consume usage." }]);
  assert.equal((await sql`SELECT 1 FROM story_signals WHERE article_id=${repost} AND story_id=${g.storyId}`).length, 1, "its heat evidence stays with the story");
  await assert.rejects(moveToFact(repost, "f-missing", "x", "test"), /目标事实不存在/);
});

test("an in-flight digest cannot overwrite an editor revision or a merge, and its paid response remains reusable", async () => {
  const s = await source('digest-concurrency', 'T1');
  for (const merge of [false, true]) {
    const g = await story();
    await report(s, g, {title:'Dots 的同一条真实报道',hours:1});
    const target = merge ? await story('人工合并目标') : null;
    const entered = gate(), release = gate();
    digestHold = {entered,release};
    const pending = composeStoryDigest(g.storyId);
    await entered.promise;
    const user = digestPrompt;
    try {
      await sql`UPDATE stories SET version=version+2,origin='manual',title='人工修正后的事件',digest='人工修正后的综述内容',latest='人工确认进展',merged_into=${target?.storyId ?? null} WHERE id=${g.storyId}`;
    } finally { release.open(); }
    assert.deepEqual(await pending,{updated:false});
    const [stored] = await sql`SELECT version,title,digest,latest,merged_into FROM stories WHERE id=${g.storyId}`;
    assert.deepEqual({...stored},{version:3,title:'人工修正后的事件',digest:'人工修正后的综述内容',latest:'人工确认进展',merged_into:target?.storyId ?? null});
    assert.equal((await sql`SELECT 1 FROM story_digests WHERE story_id=${g.storyId}`).length,0,'obsolete input cannot create digest history');
    const calls = provider.hits();
    const reused = await chatJson({model:'deepseek-flash',purpose:'story_digest',subject:`story:${g.storyId}@1`,promptVersion:DIGEST_PROMPT_VERSION,
      system:DIGEST_SYSTEM,user,schema:DigestSchema,...DIGEST_SAMPLING});
    assert.equal(provider.hits(),calls,'the settled response is reused without another provider request');
    const [receipt] = await sql`SELECT status FROM receipts WHERE id=${reused.receiptId}`;
    assert.equal(receipt!.status,'completed');
  }
});

// A story version alone does not describe the input: an article correction, withdrawal, detachment
// or a new report can all happen while its model request is in flight without editing the story.
for (const change of ["correction", "withdrawal", "detach", "addition"] as const) {
  test(`an in-flight digest rejects changed report inputs after ${change}`, async () => {
    const s = await source(`digest-input-${change}`, "T1");
    const g = await story();
    const id = await report(s, g, { title: "生成期间可能更正的报道", hours: 2, selected: false });
    const entered = gate(), release = gate();
    digestHold = { entered, release };
    const pending = composeStoryDigest(g.storyId);
    await entered.promise;
    try {
      if (change === "correction") await overrideFields(id, { fields: { summary: "已经核实的更正摘要" }, reason: "correct input", version: 0 }, "test");
      if (change === "withdrawal") await setVisibility(id, { visibility: "withdrawn", reason: "withdraw input", version: 0 }, "test");
      if (change === "detach") await detachFromFact(id, "wrong fact", "test");
      if (change === "addition") await report(s, g, { title: "模型请求后抵达的新进展", hours: 1, selected: false });
    } finally { release.open(); }
    assert.deepEqual(await pending, { updated: false });
    assert.equal((await sql`SELECT 1 FROM story_digests WHERE story_id = ${g.storyId}`).length, 0);
    if (change === "correction" || change === "addition") {
      assert.equal((await composeStoryDigest(g.storyId)).updated, true, "a subsequent job accepts the current evidence");
      assert.ok(digestPrompt.includes(change === "correction" ? "已经核实的更正摘要" : "模型请求后抵达的新进展"));
    }
  });
}

test("structured story brief persists with inputs_hash verification, extracts HTML tables, and surfaces official X factMedia", async () => {
  const md = extractHtmlTables('<div><table><tr><th>Model</th><th>OSWorld</th></tr><tr><td>V4.1-Flash</td><td>83.3</td></tr></table></div>');
  assert.match(md, /\| Model \| OSWorld \|/);
  assert.match(md, /\| V4\.1-Flash \| 83\.3 \|/);
  assert.equal(normalizeStoryBrief({ benchmarks: [{ name: "Single", entries: [{ model: "OnlyOne", value: 10 }] }] }), null, "a single entry is not a comparison");

  const webSrc = await source("brief-web", "T1");
  const xSrcId = `${key}-brief-x`;
  await sql`INSERT INTO sources (id,name,kind,tier,participation_mode,config,first_party,next_fetch_at)
    VALUES (${xSrcId},'Lab Official · X','x_search','T1_5','editorial',${sql.json({})},true,'2100-01-01')`;
  const g = await story();
  const webId = await report(webSrc, g, { title: "Lab releases Flash-2", hours: 2 });
  await sql`UPDATE publications SET body_mode = 'summary' WHERE article_id = ${webId}`;
  const xId = `${key}-brief-x-post`;
  await sql`INSERT INTO articles (id,source_id,identity_key,url,title,timeline_at,discovered_at,published_at,x_post)
    VALUES (${xId},${xSrcId},${xId},${`https://x.com/lab/status/123`},'Official charts',${at(1)},${at(1)},${at(1)},
      ${sql.json({ handle: "lab", authorName: "Lab", text: "Benchmarks attached", media: [{ kind: "image", url: "https://pbs.twimg.com/media/chart1.png", width: 2400, height: 1200 }] })})`;
  await sql`INSERT INTO publications (article_id,source_id,title,summary,url,channel,first_party,timeline_at,discovered_at,published_at,sort_at,story_id,fact_id,selected,eligible,visible_after,tags,body_mode,score,visibility)
    VALUES (${xId},${xSrcId},'Official charts','Benchmarks attached','https://x.com/lab/status/123','x',true,${at(1)},${at(1)},${at(1)},${at(1)},${g.storyId},${g.factId},true,true,${at(1)},${[key]},'summary',80,'public')`;
  await sql`INSERT INTO fact_articles (fact_id,article_id,role) VALUES (${g.factId},${xId},'report')`;

  const sampleBrief = normalizeStoryBrief({
    metrics: [{ label: "OSWorld", value: "83.3", detail: "+7.8 vs Sol" }],
    benchmarks: [{ name: "OSWorld", unit: "%", scaleMax: 100, entries: [{ model: "Flash-2", value: 83.3, highlight: true }, { model: "Sol", value: 75.5 }] }],
    table: { title: "Specs", columns: ["Item", "Value"], rows: [["License", "MIT"], ["Weights", "510GB"]] },
  })!;
  assert.equal((await composeStoryDigest(g.storyId)).updated, true);
  await sql`UPDATE story_digests SET brief = ${sql.json(sampleBrief as never)} WHERE story_id = ${g.storyId}`;

  const detail = await loadItemDetail(webId, "zh", now);
  assert.equal(detail.kind, "found");
  if (detail.kind !== "found") return;
  assert.deepEqual(detail.item.story?.brief, sampleBrief);
  assert.equal(detail.item.factMedia?.itemId, xId);
  assert.equal(detail.item.factMedia?.items.length, 1);
  assert.equal((await loadStoryDetail(g.storyId, now))?.brief?.benchmarks?.[0]?.name, "OSWorld");

  // Withdrawing a cited report hides both digest and brief together.
  await setVisibility(xId, { visibility: "withdrawn", reason: "withdraw", version: 0 }, "test");
  const afterWithdraw = await storyTexts([g.storyId], now);
  assert.equal(afterWithdraw.get(g.storyId)!.digest, null);
  assert.equal(afterWithdraw.get(g.storyId)!.brief, null);
  const detailAfter = await loadItemDetail(webId, "zh", now);
  assert.equal(detailAfter.kind, "found");
  if (detailAfter.kind === "found") assert.equal(detailAfter.item.factMedia, undefined);
});

test("selected stories extract benchmark charts via vision once, inject facts into digest, and skip unselected or failing vision cleanly", async () => {
  assert.deepEqual(
    selectChartCandidateImages({
      media: [
        { kind: "image", url: "https://example.org/logo.png", width: 800, height: 400 },
        { kind: "image", url: "https://example.org/tiny.png", width: 64, height: 64 },
        { kind: "image", url: "https://example.org/photo.jpg", width: 1200, height: 800 },
        { kind: "image", url: "https://example.org/v4_benchmark_table.png", width: 1600, height: 900 },
        { kind: "video", url: "https://example.org/demo.mp4" },
      ],
    }),
    ["https://example.org/v4_benchmark_table.png", "https://example.org/photo.jpg"],
    "benchmark-named charts sort first while logos, tiny icons and videos are skipped",
  );

  const chartUrl = `https://example.org/${key}/v5_benchmark_table.png`;
  const pngBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const cached = imageCacheFile(chartUrl, "full");
  await mkdir(path.dirname(cached), { recursive: true });
  await writeFile(cached, pngBytes);
  await writeFile(`${cached}.type`, "image/png");

  let visionHits = 0;
  let failVision = false;
  const visionProvider = await stub((_hit, req) => {
    visionHits += 1;
    if (failVision) return { status: 500, body: "vision outage" };
    const payload = JSON.parse(req.body) as { messages: Array<{ content: unknown }> };
    const parts = payload.messages[1]?.content;
    assert.ok(Array.isArray(parts) && parts.some((p: any) => p.type === "image_url" && String(p.image_url?.url).startsWith("data:image/png;base64,")));
    return {
      id: `vision-${visionHits}`,
      choices: [{
        message: {
          content: JSON.stringify({
            figures: [{
              title: "Flash-3 Benchmark Comparison",
              kind: "benchmark",
              unit: "%",
              lowerIsBetter: false,
              note: "Official evaluation chart",
              markdown: "| Benchmark | Flash-3 | Flash-2 |\n| --- | --- | --- |\n| OSWorld | 88.4 | 83.3 |",
            }],
          }),
        },
      }],
      usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 },
    };
  });

  const savedEnv = {
    CHART_EXTRACT_MODEL: process.env.CHART_EXTRACT_MODEL,
    ZHIPU_BASE_URL: process.env.ZHIPU_BASE_URL,
    ZHIPU_API_KEY: process.env.ZHIPU_API_KEY,
  };
  process.env.CHART_EXTRACT_MODEL = "glm-5.3-flash";
  process.env.ZHIPU_BASE_URL = `${visionProvider.url}/v1`;
  process.env.ZHIPU_API_KEY = "vision-test-key";
  invalidateModelCache();

  try {
    const src = await source("chart-vision", "T1");

    // 1) Non-selected story never triggers vision extraction.
    const unselectedStory = await story("Unselected chart story");
    const unselId = await report(src, unselectedStory, { title: "Unselected post with chart", hours: 2, selected: false });
    await sql`UPDATE articles SET media = ${sql.json([{ kind: "image", url: chartUrl, width: 1600, height: 900 }])} WHERE id = ${unselId}`;
    assert.equal((await composeStoryDigest(unselectedStory.storyId)).updated, true);
    assert.equal(visionHits, 0, "unselected stories do not spend vision calls");

    // 2) Transient vision failure skips gracefully without blocking digest or poisoning chart_notes.
    const selStory = await story("Selected chart story");
    const selId = await report(src, selStory, { title: "Lab releases Flash-3 with chart-only scores", hours: 2, selected: true });
    await sql`UPDATE articles SET body_status = 'none', body_text = NULL, media = ${sql.json([{ kind: "image", url: chartUrl, width: 1600, height: 900 }])} WHERE id = ${selId}`;
    failVision = true;
    assert.equal((await composeStoryDigest(selStory.storyId)).updated, true);
    assert.equal(visionHits, 1);
    const [afterFail] = await sql<{ chart_notes: unknown }[]>`SELECT chart_notes FROM articles WHERE id = ${selId}`;
    assert.equal(afterFail!.chart_notes, null, "failed vision call does not poison chart_notes cache");

    // 3) Once vision succeeds, chart facts persist, feed into digest prompt (even when body_text is null), and cache on rewrite.
    failVision = false;
    assert.equal((await composeStoryDigest(selStory.storyId, { rewrite: true })).updated, true);
    assert.equal(visionHits, 2);
    assert.ok(digestPrompt.includes("图表提取数据：") && digestPrompt.includes("OSWorld | 88.4 | 83.3"));
    const [cachedRow] = await sql<{ chart_notes: { notes: string } | null }[]>`SELECT chart_notes FROM articles WHERE id = ${selId}`;
    assert.ok(cachedRow!.chart_notes?.notes.includes("Flash-3 Benchmark Comparison"));

    assert.equal((await composeStoryDigest(selStory.storyId, { rewrite: true })).updated, true);
    assert.equal(visionHits, 2, "subsequent digest rewrites reuse cached articles.chart_notes with zero extra vision calls");
  } finally {
    await visionProvider.close();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    invalidateModelCache();
  }
});
