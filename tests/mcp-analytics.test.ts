import "./setup.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, beforeEach, test } from "node:test";
import { setTimeout } from "node:timers/promises";
import Fastify from "fastify";
import { z } from "zod";
import { EditionUnavailableError } from "@aihot/backend/publication/distribution";
import { SearchBusyError } from "@aihot/backend/publication/pool";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { closeDb, sql } from "@aihot/backend/db";
import { mcpAnalyticsOverview, siteAnalyticsOverview } from "@aihot/backend/admin/analytics";
import { dailyRetention } from "@aihot/backend/operations/retention";
import { installModules } from "@aihot/backend/modules";
import { SERVER_MODULES } from "@aihot/site/modules/server";
import { recordMcpUsage } from "@aihot/backend/site/mcp-analytics";
import { MCP_TOOL_NAMES as T, mcpToolName } from "@aihot/contracts/mcp";
import { buildApp } from "../apps/api/src/app.ts";
import { registerMcp } from "../apps/api/src/routes/mcp.ts";

installModules(SERVER_MODULES);
const app = await buildApp();
after(async () => { await app.close(); await closeDb(); });
beforeEach(async () => { await sql`TRUNCATE mcp_usage_daily`; });

function rpc(method: string, params: unknown = {}, headers: Record<string, string> = {}) {
  return app.inject({ method: "POST", url: "/api/mcp", headers: { host: "localhost", accept: "application/json, text/event-stream", ...headers },
    payload: { jsonrpc: "2.0", id: 1, method, params } });
}
async function settled(calls: number, checks = 0) {
  for (let i = 0; i < 200; i++) {
    const summary = await mcpAnalyticsOverview(7);
    if (summary.totals.calls === calls && summary.totals.checks === checks) return summary;
    await setTimeout(10);
  }
  assert.fail(`MCP counters did not settle to ${calls} calls / ${checks} checks`);
}

test("real SDK calls count cached answers individually and exclude explicitly marked checks", async () => {
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const client = new Client({ name: "private-client-name", version: "1" });
  const check = new Client({ name: "contract-check", version: "1" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(`${address}/api/mcp`)));
    await client.listTools();
    const results = await Promise.all(Array.from({ length: 12 }, () => client.callTool({ name: T.latest, arguments: { lang: "zh", limit: 1 } })));
    assert.ok(results.every((r) => !r.isError));
    await check.connect(new StreamableHTTPClientTransport(new URL(`${address}/api/mcp`), { requestInit: { headers: { "X-MCP-Usage": "check" } } }));
    await check.listTools();
    await check.callTool({ name: T.latest, arguments: { lang: "zh" } });
    const summary = await settled(12, 3);
    assert.equal(summary.totals.successes, 12);
    assert.equal((await siteAnalyticsOverview(7)).mcp.totals.calls, 12, "the admin overview includes the MCP summary");
    assert.equal(summary.totals.initializes, 1);
    assert.equal(summary.totals.discoveries, 1);
    assert.equal(summary.totals.activeDays, 1);
    assert.equal(summary.daily.length, 7);
    assert.equal(summary.daily.at(-1)?.calls, 12);
    assert.equal(summary.tools[0]?.calls, 12);
    assert.ok(summary.totals.averageMs >= 0);
    assert.ok(summary.totals.maxMs >= summary.totals.averageMs);
    assert.ok(summary.totals.lastCallAt);
    const admin = await app.inject({ url: "/api/admin/analytics?days=7" });
    assert.equal(admin.statusCode, 401);
    const columns = await sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'mcp_usage_daily' ORDER BY ordinal_position`;
    assert.deepEqual(columns.map((r) => r.column_name), ["day", "operation", "tool", "outcome", "is_check", "calls", "duration_ms", "max_duration_ms", "last_seen_at"]);
  } finally { await client.close(); await check.close(); }
});

test("JSON and legacy SSE distinguish domain failures, schema rejection and unknown tools", async () => {
  const badDate = await rpc("tools/call", { name: T.daily, arguments: { date: "2026-02-30" } });
  assert.equal(badDate.statusCode, 200);
  assert.match(badDate.body, /invalid_request/);
  const missing = await rpc("tools/call", { name: T.story, arguments: { public_id: "private-story-that-does-not-exist" } });
  assert.match(missing.body, /not_found/);
  const invalid = await rpc("tools/call", { name: T.latest, arguments: { limit: "many" } });
  assert.match(invalid.body, /isError/);
  await rpc("tools/call", { name: "arbitrary-user-controlled-private-name", arguments: {} });
  const sse = await rpc("tools/call", { name: T.latest, arguments: { lang: "zh" } }, { "mcp-protocol-version": "2025-03-26" });
  assert.match(String(sse.headers["content-type"]), /text\/event-stream/);
  assert.match(sse.body, /event: message/);
  const module = await rpc("tools/call", { name: mcpToolName("get_cost_of_intelligence"), arguments: {} });
  assert.equal(module.statusCode, 200);
  assert.doesNotMatch(module.body, /"isError":true/);
  const summary = await settled(6);
  assert.equal(summary.totals.successes, 2);
  assert.equal(summary.totals.errors, 4);
  assert.deepEqual(summary.errors.map((r) => [r.outcome, r.calls]), [["invalid_arguments", 1], ["invalid_request", 1], ["not_found", 1], ["unknown_tool", 1]]);
  assert.ok(summary.tools.some((r) => r.tool === "__unknown__" && r.calls === 1));
  const stored = JSON.stringify(await sql`SELECT * FROM mcp_usage_daily`);
  assert.doesNotMatch(stored, /private-story|arbitrary-user-controlled/);
});

test("arguments agents commonly get wrong still reach the tool", async () => {
  const call = async (method: string, params: unknown = {}) => {
    const body = (await rpc(method, params)).body;
    return JSON.parse(body.startsWith("{") ? body : body.split("\n").find((line) => line.startsWith("data:"))!.slice(5)).result;
  };
  const tooMany = await call("tools/call", { name: T.latest, arguments: { lang: "zh", limit: 500, days: 3 } });
  assert.equal(tooMany.isError, undefined, "an out-of-range limit and an unknown argument do not fail the call");
  assert.ok(tooMany.structuredContent.items.length <= 30);
  const month = await call("tools/call", { name: T.search, arguments: { lang: "zh", q: "model", window: "30d", max_results: 5 } });
  assert.equal(month.isError, undefined);
  assert.equal(month.structuredContent.query.window, "30d");
  const link = await call("tools/call", { name: T.story, arguments: { lang: "zh", public_id: "https://e-acc.ai/zh/story/no-such-story?ref=x" } });
  assert.equal(link.structuredContent.error.code, "not_found", "a story link is read as its public ID and looked up");
  const latest = (await call("tools/list")).tools.find((t: { name: string }) => t.name === T.latest).inputSchema;
  assert.deepEqual([latest.properties.limit.default, latest.properties.limit.maximum, latest.required ?? []], [10, 30, []], "the advertised schema still states the range and default");
  const region = await call("tools/call", { name: T.search, arguments: { lang: "zh-CN", q: "model" } });
  assert.equal(region.isError, undefined, "a language tag with a region is read by its language");
  const summary = await settled(4);
  assert.deepEqual(summary.errors.map((r) => r.outcome), ["not_found"]);
});

test("an item link from latest or search opens the event the item belongs to", async () => {
  // Six weeks old: outside every latest and search window, so the other tools here never meet it.
  const day = new Date(Date.now() - 42 * 86_400_000);
  const id = `mcp-item-${randomUUID()}`;
  await sql`INSERT INTO sources (id,name,kind,tier,participation_mode,next_fetch_at) VALUES (${id},'来源','rss','T1','editorial','2100-01-01')`;
  const [s] = await sql`INSERT INTO stories (public_id,title,first_report_at,latest_at,latest) VALUES (${randomUUID()},'事件',${day},${day},'进展') RETURNING id, public_id`;
  const [f] = await sql`INSERT INTO facts (public_id,story_id,title) VALUES (${`f-${randomUUID()}`},${s!.id},'事件') RETURNING id`;
  await sql`INSERT INTO articles (id,source_id,identity_key,url,title,timeline_at,discovered_at,published_at)
    VALUES (${id},${id},${id},${`https://example.org/${id}`},'报道',${day},${day},${day})`;
  await sql`INSERT INTO publications (article_id,source_id,title,summary,url,channel,timeline_at,discovered_at,published_at,sort_at,story_id,fact_id,selected,eligible,visible_after,body_mode,score)
    VALUES (${id},${id},'报道','报道',${`https://example.org/${id}`},'news',${day},${day},${day},${day},${s!.id},${f!.id},true,true,${day},'full',70)`;
  await sql`INSERT INTO fact_articles (fact_id,article_id,role,evidence) VALUES (${f!.id},${id},'report','报道')`;
  const code = async (publicId: string) => {
    const body = (await rpc("tools/call", { name: T.story, arguments: { lang: "zh", public_id: publicId } })).body;
    return JSON.parse(body.startsWith("{") ? body : body.split("\n").find((line) => line.startsWith("data:"))!.slice(5)).result.structuredContent.error?.code;
  };
  // The fixture stores no edition, so a found event answers edition_unavailable; an ID that is nothing answers not_found.
  for (const link of [`https://e-acc.ai/items/${id}`, `https://e-acc.ai/zh/items/${id}.md`, id, `https://e-acc.ai/story/${s!.public_id}.md`]) {
    assert.equal(await code(link), "edition_unavailable", link);
  }
  assert.equal(await code(`https://e-acc.ai/items/${id}-gone`), "not_found");
  await sql`DELETE FROM fact_articles WHERE article_id=${id}`;
  await sql`DELETE FROM publications WHERE article_id=${id}`;
  await sql`DELETE FROM articles WHERE id=${id}`;
  await sql`DELETE FROM facts WHERE story_id=${s!.id}`;
  await sql`DELETE FROM stories WHERE id=${s!.id}`;
  await sql`DELETE FROM sources WHERE id=${id}`;
});

test("preflight, notifications and host/origin rejections are not tool usage", async () => {
  await app.inject({ method: "OPTIONS", url: "/api/mcp", headers: { host: "localhost", origin: "http://localhost:3000", "access-control-request-headers": "x-mcp-usage" } });
  await rpc("notifications/initialized");
  await rpc("tools/call", { name: T.latest }, { host: "evil.invalid" });
  await rpc("tools/call", { name: T.latest }, { origin: "https://evil.invalid" });
  await app.inject({ method: "POST", url: "/api/mcp", headers: { host: "localhost", accept: "application/json, text/event-stream" }, payload: { id: 1, method: "tools/call", params: { name: T.latest } } });
  await rpc("unknown/method");
  assert.equal((await mcpAnalyticsOverview()).totals.calls, 0);
  assert.equal((await sql`SELECT * FROM mcp_usage_daily`).length, 0);
});

test("aggregation uses weighted durations, zero-filled windows and excludes checks and out-of-window rows", async () => {
  await sql`INSERT INTO mcp_usage_daily (day, operation, tool, outcome, is_check, calls, duration_ms, max_duration_ms) VALUES
    ((now() AT TIME ZONE 'Asia/Taipei')::date, 'tools/call', ${T.latest}, 'success', false, 3, 60, 30),
    ((now() AT TIME ZONE 'Asia/Taipei')::date - 1, 'tools/call', ${T.latest}, 'internal_error', false, 1, 100, 100),
    ((now() AT TIME ZONE 'Asia/Taipei')::date, 'tools/call', ${T.latest}, 'success', true, 200, 20000, 100),
    ((now() AT TIME ZONE 'Asia/Taipei')::date - 7, 'tools/call', ${T.latest}, 'success', false, 999, 999, 1)`;
  const s = await mcpAnalyticsOverview(7);
  assert.equal(s.totals.calls, 4);
  assert.equal(s.totals.averageMs, 40);
  assert.equal(s.tools[0]?.averageMs, 40);
  assert.equal(s.totals.maxMs, 100);
  assert.equal(s.totals.checks, 200);
  assert.equal(s.totals.activeDays, 2);
  assert.equal(s.daily[0]?.calls, 0);
  assert.equal((await mcpAnalyticsOverview(500)).daily.length, 30);
});

test("daily retention keeps exactly the current 90 calendar days", async () => {
  await recordMcpUsage({ operation: "tools/call", tool: T.latest, outcome: "success", isCheck: false, durationMs: 1 });
  await sql`INSERT INTO mcp_usage_daily (day, operation, tool, outcome) VALUES
    ((now() AT TIME ZONE 'Asia/Taipei')::date - 89, 'tools/call', ${T.latest}, 'success'),
    ((now() AT TIME ZONE 'Asia/Taipei')::date - 90, 'tools/call', ${T.latest}, 'success')`;
  assert.equal((await dailyRetention()).deletedMcpUsage, 1);
  assert.equal((await sql`SELECT * FROM mcp_usage_daily`).length, 2);
});

test("a failed analytics write cannot change a successful MCP result", async () => {
  const isolated = Fastify();
  let writes = 0;
  registerMcp(isolated, async () => { writes++; throw new Error("analytics unavailable"); });
  try {
    const response = await isolated.inject({ method: "POST", url: "/api/mcp", headers: { host: "localhost", accept: "application/json, text/event-stream" },
      payload: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
    assert.equal(response.statusCode, 200);
    assert.match(response.body, /tools/);
    assert.equal(writes, 1);
  } finally { await isolated.close(); }
});

test("worker-publication and capacity failures remain failed tools even with HTTP 200", async () => {
  installModules([{ name: "usage-fixture", agent: { abilities: [{
    path: "/usage-fixture", title: "fixture", ask: "fixture", answer: async () => "fixture", etagPrefix: "fixture", cacheControl: "no-store",
    mcp: { tool: "usage_fixture", use: "for testing", description: "fixture", input: z.strictObject({ kind: z.enum(["edition", "busy", "internal"]) }),
      run: async ({ kind }) => { throw kind === "edition" ? new EditionUnavailableError() : kind === "busy" ? new SearchBusyError(5) : new Error("private backend details"); } },
  }] } }]);
  const isolated = Fastify();
  registerMcp(isolated, recordMcpUsage);
  try {
    for (const kind of ["edition", "busy", "internal"]) {
      const response = await isolated.inject({ method: "POST", url: "/api/mcp", headers: { host: "localhost", accept: "application/json, text/event-stream" },
        payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: mcpToolName("usage_fixture"), arguments: { kind } } } });
      assert.equal(response.statusCode, 200);
      assert.doesNotMatch(response.body, /private backend details/);
    }
    const summary = await settled(3);
    assert.equal(summary.totals.successes, 0);
    assert.deepEqual(summary.errors.map((r) => r.outcome), ["busy", "edition_unavailable", "internal_error"]);
  } finally { await isolated.close(); installModules(SERVER_MODULES); }
});

test("tools/list serializes every tool schema and normalizes common agent aliases and URLs", async () => {
  const call = async (method: string, params: unknown = {}) => {
    const body = (await rpc(method, params)).body;
    return JSON.parse(body.startsWith("{") ? body : body.split("\n").find((line) => line.startsWith("data:"))!.slice(5)).result;
  };
  const listed = await call("tools/list");
  assert.ok(Array.isArray(listed.tools) && listed.tools.length >= 7);
  for (const tool of listed.tools) {
    assert.equal(tool.inputSchema?.type, "object", `${tool.name} schema serializes as object`);
  }
  const searchSchema = listed.tools.find((t: { name: string }) => t.name === T.search).inputSchema;
  assert.deepEqual(searchSchema.required, ["q"], `${T.search} advertises q as required so zero-arg probes skip it`);
  const storySchema = listed.tools.find((t: { name: string }) => t.name === T.story).inputSchema;
  assert.deepEqual(storySchema.required, ["public_id"], `${T.story} advertises public_id as required so zero-arg probes skip it`);
  for (const key of ["public_id", "id", "story_id", "url"]) assert.equal(storySchema.properties[key].type, "string");

  // Seed two Chinese-ready items so numeric string limits ("1") can be verified on both search and latest.
  const limitSource = `mcp-limit-${randomUUID()}`;
  await sql`INSERT INTO sources (id,name,kind,tier,participation_mode,next_fetch_at) VALUES (${limitSource},'Limit','rss','T1','editorial','2100-01-01')`;
  const limitItems = [`${limitSource}-1`, `${limitSource}-2`];
  for (const itemId of limitItems) {
    await sql`INSERT INTO articles (id,source_id,identity_key,url,title,language,timeline_at,discovered_at,published_at)
      VALUES (${itemId},${limitSource},${itemId},${`https://example.org/${itemId}`},'限流测试模型','zh',now(),now(),now())`;
    await sql`INSERT INTO publications (article_id,source_id,title,summary,url,channel,timeline_at,discovered_at,published_at,sort_at,selected,eligible,seat,visible_after,body_mode,score,category,editorial_language,search_text)
      VALUES (${itemId},${limitSource},'限流测试模型',NULL,${`https://example.org/${itemId}`},'news',now(),now(),now(),now(),true,true,true,now() - interval '1 minute','summary',80,'ai-products','zh','限流测试模型')`;
  }
  try {
    // Search aliases: query fallback, trimming before length check, numeric string count, window & category aliases.
    const searchAlias = await call("tools/call", {
      name: T.search,
      arguments: { query: `  ${"x".repeat(200)}  `, window: "1m", category: "models", limit: "5" },
    });
    assert.equal(searchAlias.isError, undefined);
    assert.equal(searchAlias.structuredContent.query.q, "x".repeat(200));
    assert.equal(searchAlias.structuredContent.query.window, "30d");
    assert.equal(searchAlias.structuredContent.query.category, "ai-models");

    const searchLimit = await call("tools/call", {
      name: T.search,
      arguments: { lang: "zh", query: "  限流测试模型  ", window: "today", category: "all", limit: "1" },
    });
    assert.equal(searchLimit.isError, undefined);
    assert.equal(searchLimit.structuredContent.query.window, "24h");
    assert.equal(searchLimit.structuredContent.query.category, null);
    assert.equal(searchLimit.structuredContent.items.length, 1);

    const emptySearch = await call("tools/call", { name: T.search, arguments: {} });
    assert.equal(emptySearch.isError, true, "omitting required q fails schema validation");

    for (const badArgs of [{ q: " a " }, { query: " a " }, { q: "x".repeat(201) }]) {
      const bad = await call("tools/call", { name: T.search, arguments: badArgs });
      assert.equal(bad.isError, true);
      assert.equal(bad.structuredContent.error.code, "invalid_request");
    }

    // Latest aliases: window, category, and numeric string limit.
    const latestAlias = await call("tools/call", {
      name: T.latest,
      arguments: { lang: "zh", window: "week", category: "products", limit: "1" },
    });
    assert.equal(latestAlias.isError, undefined);
    assert.equal(latestAlias.structuredContent.query.window, "7d");
    assert.equal(latestAlias.structuredContent.query.category, "ai-products");
    assert.equal(latestAlias.structuredContent.items.length, 1);
  } finally {
    await sql`DELETE FROM publications WHERE source_id=${limitSource}`;
    await sql`DELETE FROM articles WHERE source_id=${limitSource}`;
    await sql`DELETE FROM sources WHERE id=${limitSource}`;
  }

  // Daily/weekly/monthly treat "latest" and "" as undefined (not invalid_arguments); seeded daily succeeds.
  const dailyKey = "2096-02-01";
  await sql`INSERT INTO reports (kind, key, window_start, window_end, content, generated_at, origin, editorial_language)
    VALUES ('daily', ${dailyKey}, now(), now(), ${sql.json({ lead: { title: "Lead", leadParagraph: "Body" }, sections: [] } as never)}, now(), 'manual', 'en')`;
  try {
    for (const val of ["latest", "LATEST", ""]) {
      const res = await call("tools/call", { name: T.daily, arguments: { date: val } });
      assert.equal(res.isError, undefined, `${T.daily}(date=${JSON.stringify(val)}) succeeds`);
      assert.equal(res.structuredContent.report.date, dailyKey);
    }
  } finally {
    await sql`DELETE FROM reports WHERE kind = 'daily' AND key = ${dailyKey}`;
  }
  for (const [tool, argKey] of [[T.weekly, "week"], [T.monthly, "month"]] as const) {
    for (const val of ["latest", "LATEST", ""]) {
      const res = await call("tools/call", { name: tool, arguments: { [argKey]: val } });
      assert.equal(res.structuredContent.error?.code, "not_found", `${tool}(${argKey}=${JSON.stringify(val)}) skips regex rejection`);
    }
  }

  // Story: missing identifier fails schema validation; whitespace gives invalid_request; unknown ID guides to eacc_get_hot_topics / eacc_search.
  const omittedStory = await call("tools/call", { name: T.story, arguments: {} });
  assert.equal(omittedStory.isError, true, "omitting required public_id fails schema validation");

  for (const blankArgs of [{ public_id: "   " }, { id: "   " }]) {
    const emptyStory = await call("tools/call", { name: T.story, arguments: blankArgs });
    assert.equal(emptyStory.structuredContent.error.code, "invalid_request");
    assert.match(emptyStory.structuredContent.error.message, new RegExp(T.hot));
  }

  const missingStory = await call("tools/call", { name: T.story, arguments: { id: "nonexistent-story-id" } });
  assert.equal(missingStory.structuredContent.error.code, "not_found");
  assert.match(missingStory.structuredContent.error.message, new RegExp(`${T.search}.*${T.hot}`));

  // Story URL extraction & alias keys on a real story/item fixture.
  const day = new Date(Date.now() - 42 * 86_400_000);
  const id = `mcp-alias-${randomUUID()}`;
  await sql`INSERT INTO sources (id,name,kind,tier,participation_mode,next_fetch_at) VALUES (${id},'来源','rss','T1','editorial','2100-01-01')`;
  const [s] = await sql`INSERT INTO stories (public_id,title,first_report_at,latest_at,latest) VALUES (${randomUUID()},'事件',${day},${day},'进展') RETURNING id, public_id`;
  const [f] = await sql`INSERT INTO facts (public_id,story_id,title) VALUES (${`f-${randomUUID()}`},${s!.id},'事件') RETURNING id`;
  await sql`INSERT INTO articles (id,source_id,identity_key,url,title,timeline_at,discovered_at,published_at)
    VALUES (${id},${id},${id},${`https://example.org/${id}`},'报道',${day},${day},${day})`;
  await sql`INSERT INTO publications (article_id,source_id,title,summary,url,channel,timeline_at,discovered_at,published_at,sort_at,story_id,fact_id,selected,eligible,visible_after,body_mode,score)
    VALUES (${id},${id},'报道','报道',${`https://example.org/${id}`},'news',${day},${day},${day},${day},${s!.id},${f!.id},true,true,${day},'full',70)`;
  await sql`INSERT INTO fact_articles (fact_id,article_id,role,evidence) VALUES (${f!.id},${id},'report','报道')`;
  try {
    for (const args of [
      { lang: "zh", public_id: `\`https://e-acc.ai/items/${id}/original?ref=x\`` },
      { lang: "zh", id: `"/api/v1/items/${id}"` },
      { lang: "zh", story_id: `  'https://e-acc.ai/zh/story/${s!.public_id}'  ` },
      { lang: "zh", url: `https://e-acc.ai/zh/items/${id}` },
      { lang: "chinese", publicId: `[Story](https://e-acc.ai/story/${s!.public_id})` },
      { lang: "cn", storyId: s!.public_id },
      { lang: "zh", item_id: id },
      { lang: "zh", itemId: id },
      { lang: "zh", article_id: id },
      { lang: "zh", link: `<https://e-acc.ai/items/${id}>` },
    ]) {
      const res = await call("tools/call", { name: T.story, arguments: args });
      assert.equal(res.structuredContent.error?.code, "edition_unavailable", JSON.stringify(args));
    }

    // Search aliases: keyword / keywords array / topic / spaced category & natural window + lowercase/spaced period keys.
    for (const args of [
      { lang: "english", keyword: "model", window: "14d", category: "llms" },
      { lang: "en", keywords: ["model", "release"], window: "all", category: "news" },
      { lang: "zh", topic: "model", window: "7 days", category: "AI Models" },
      { lang: "en", q: "model", window: "past 30 days", category: "ai products" },
    ]) {
      const res = await call("tools/call", { name: T.search, arguments: args });
      assert.equal(res.isError, undefined, JSON.stringify(args));
    }
    const lowerWeek = await call("tools/call", { name: T.weekly, arguments: { week: "2026-w51" } });
    assert.equal(lowerWeek.structuredContent.error?.code, "not_found", "lowercase week key normalizes instead of failing invalid_arguments");
    const thisWeek = await call("tools/call", { name: T.weekly, arguments: { week: "this week" } });
    assert.equal(thisWeek.structuredContent.error?.code, "not_found", "spaced 'this week' normalizes to latest instead of invalid_arguments");
    const thisMonth = await call("tools/call", { name: T.monthly, arguments: { month: "this month" } });
    assert.equal(thisMonth.structuredContent.error?.code, "not_found", "spaced 'this month' normalizes to latest instead of invalid_arguments");

    // Item whose story was merged still resolves to the surviving story, and a standalone item gives an actionable hint.
    const [surviving] = await sql`INSERT INTO stories (public_id,title,first_report_at,latest_at,latest) VALUES (${randomUUID()},'合并后事件',${day},${day},'最新进展') RETURNING id, public_id`;
    const [mergedStory] = await sql`INSERT INTO stories (public_id,title,first_report_at,latest_at,latest,merged_into) VALUES (${randomUUID()},'旧事件',${day},${day},'旧进展',${surviving!.id}) RETURNING id, public_id`;
    const [sf] = await sql`INSERT INTO facts (public_id,story_id,title) VALUES (${`f-${randomUUID()}`},${surviving!.id},'合并后事件') RETURNING id`;
    const mergedItemId = `mcp-merged-${randomUUID()}`;
    const standaloneId = `mcp-standalone-${randomUUID()}`;
    await sql`INSERT INTO articles (id,source_id,identity_key,url,title,timeline_at,discovered_at,published_at)
      VALUES (${mergedItemId},${id},${mergedItemId},${`https://example.org/${mergedItemId}`},'合并报道',${day},${day},${day}),
             (${standaloneId},${id},${standaloneId},${`https://example.org/${standaloneId}`},'独立报道',${day},${day},${day})`;
    await sql`INSERT INTO publications (article_id,source_id,title,summary,url,channel,timeline_at,discovered_at,published_at,sort_at,story_id,fact_id,selected,eligible,visible_after,body_mode,score)
      VALUES (${mergedItemId},${id},'合并报道','合并报道',${`https://example.org/${mergedItemId}`},'news',${day},${day},${day},${day},${mergedStory!.id},${sf!.id},true,true,${day},'full',70),
             (${standaloneId},${id},'独立报道','独立报道',${`https://example.org/${standaloneId}`},'news',${day},${day},${day},${day},NULL,NULL,true,true,${day},'full',70)`;
    await sql`INSERT INTO fact_articles (fact_id,article_id,role,evidence) VALUES (${sf!.id},${mergedItemId},'report','合并报道')`;
    try {
      const mergedRes = await call("tools/call", { name: T.story, arguments: { lang: "zh", item_id: mergedItemId } });
      assert.equal(mergedRes.structuredContent.error?.code, "edition_unavailable", "item pointing to merged story resolves through merge chain");
      const standaloneRes = await call("tools/call", { name: T.story, arguments: { lang: "zh", public_id: standaloneId } });
      assert.equal(standaloneRes.structuredContent.error?.code, "not_found");
      assert.match(standaloneRes.structuredContent.error.message, /standalone public report/i);
      const topicRes = await call("tools/call", { name: T.story, arguments: { lang: "en", public_id: "openai gpt 6" } });
      assert.equal(topicRes.structuredContent.error?.code, "not_found");
      assert.match(topicRes.structuredContent.error.message, new RegExp(T.search));
    } finally {
      await sql`DELETE FROM fact_articles WHERE article_id IN (${mergedItemId}, ${standaloneId})`;
      await sql`DELETE FROM publications WHERE article_id IN (${mergedItemId}, ${standaloneId})`;
      await sql`DELETE FROM articles WHERE id IN (${mergedItemId}, ${standaloneId})`;
      await sql`DELETE FROM facts WHERE story_id IN (${surviving!.id}, ${mergedStory!.id})`;
      await sql`DELETE FROM stories WHERE id IN (${mergedStory!.id}, ${surviving!.id})`;
    }
  } finally {
    await sql`DELETE FROM fact_articles WHERE article_id=${id}`;
    await sql`DELETE FROM publications WHERE article_id=${id}`;
    await sql`DELETE FROM articles WHERE id=${id}`;
    await sql`DELETE FROM facts WHERE story_id=${s!.id}`;
    await sql`DELETE FROM stories WHERE id=${s!.id}`;
    await sql`DELETE FROM sources WHERE id=${id}`;
  }
});
