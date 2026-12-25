import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { buildGrowthMcpServer } from "../tools/growth-mcp/server.ts";
import { REPO_ROOT, sanitizeSitePayload, shellSingleQuote, type GrowthDataDeps } from "../tools/growth-mcp/runner.ts";

const EXPECTED_TOOLS = [
  "growth_overview",
  "growth_acquisition",
  "growth_content",
  "growth_conversion",
  "growth_retention",
  "growth_weekly_report",
  "growth_outlets",
  "growth_cloudflare_traffic",
  "growth_brief",
].sort();

function fixtureDeps(): GrowthDataDeps {
  const baseOverview = {
    range: { range: "7d", from: "2026-12-18", to: "2026-12-24", days: 7, previous: { from: "2026-12-11", to: "2026-12-17" } },
    filters: {},
    goal: "subscribe_success",
    since: "2026-10-10",
    hourly: false,
    totals: { visitors: 120, newVisitors: 90, sessions: 140, views: 260, bounces: 80, engagedSessions: 55, engagedMs: 7_000_000, durationMs: 9_000_000, conversions: 3 },
    previous: { visitors: 100, newVisitors: 75, sessions: 120, views: 220, bounces: 70, engagedSessions: 50, engagedMs: 6_000_000, durationMs: 8_000_000, conversions: 2 },
    series: [{ bucket: "2026-12-24", visitors: 20, sessions: 22, views: 45, bounces: 10 }],
    previousSeries: [{ bucket: "2026-12-17", visitors: 18, sessions: 20, views: 40, bounces: 12 }],
    events: [{ key: "outbound_click", count: 14, sessions: 12 }],
    filtered: [{ reason: "agent", count: 2500 }, { reason: "unseen", count: 800 }],
    live: { visitors: 2, sessions: 2, pages: [{ key: "/", sessions: 2 }], views: Array(30).fill(0) },
  };
  const weekly = {
    weeks: 4,
    searchConsole: { enabled: true },
    rows: [{
      week: "2026-12-14", end: "2026-12-20", partial: false, days: 7, views: 410,
      sections: { essays: 45, pricing: 60 },
      subscribers: 18, signups: 3, confirmations: 1,
      distribution: [{ channel: "newsletter", visits: 4, reads: 3, confirmations: 0 }],
      confirmationsBySource: [{ source: "subscribe_page", count: 1 }],
      search: { clicks: 2, impressions: 420, inspected: 100, indexed: 40, sections: { essays: { inspected: 10, indexed: 0, clicks: 0, impressions: 12 } }, pageQueries: null },
    }],
  };
  const subscribe = {
    days: 7,
    totals: [
      { event: "subscribe_view", source: "essay_inline", locale: "zh", reason: "", count: 30 },
      { event: "subscribe_submit", source: "essay_inline", locale: "zh", reason: "", count: 3 },
      { event: "subscribe_success", source: "essay_inline", locale: "zh", reason: "", count: 3 },
      { event: "subscribe_confirmed", source: "essay_inline", locale: "zh", reason: "", count: 2 },
    ],
    daily: [],
  };
  const mcp = {
    totals: { calls: 120, successes: 110, errors: 10, initializes: 40, discoveries: 30, checks: 2, activeDays: 7, averageMs: 18.4, maxMs: 90, lastCallAt: "2026-12-24T00:00:00Z" },
    daily: [{ day: "2026-12-24", calls: 20, successes: 19 }],
    tools: [{ tool: "eacc_get_latest", calls: 100, successes: 98, errors: 2, averageMs: 15, maxMs: 50, lastCallAt: "2026-12-24T00:00:00Z" }],
    errors: [{ outcome: "not_found", calls: 6 }],
  };
  return {
    async querySite(query) {
      switch (query) {
        case "overview": return baseOverview;
        case "acquisition": return {
          range: baseOverview.range, filters: {}, totals: baseOverview.totals, previous: baseOverview.previous, filtered: baseOverview.filtered,
          channels: [{ key: "search", visitors: 20, sessions: 20, views: 22, bounces: 19, engagedMs: 2500, conversions: 0 }],
          referrers: [{ key: "google.com", visitors: 19, sessions: 19, views: 19, bounces: 19, engagedMs: 2500, conversions: 0 }],
          utm_source: [], utm_medium: [], utm_campaign: [],
          countries: [{ key: "US", visitors: 30, sessions: 30, views: 45, bounces: 20, engagedMs: 12000, conversions: 1 }],
          languages: [{ key: "en", visitors: 60, sessions: 70, views: 130, bounces: 40, engagedMs: 30000, conversions: 2 }],
          browsers: [{ key: "Chrome", visitors: 80, sessions: 90, views: 160, bounces: 50, engagedMs: 25000, conversions: 2 }],
          os: [{ key: "Linux", visitors: 18, sessions: 18, views: 18, bounces: 17, engagedMs: 2600, conversions: 0 }],
          devices: [{ key: "desktop", visitors: 80, sessions: 90, views: 170, bounces: 50, engagedMs: 35000, conversions: 2 }],
          visitor_type: [{ key: "new", visitors: 90, sessions: 95, views: 140, bounces: 65, engagedMs: 15000, conversions: 2 }],
        };
        case "content": return {
          range: baseOverview.range, filters: {}, totals: baseOverview.totals,
          routes: [{ key: "/essays/:slug", views: 45, sessions: 40, entries: 35, exits: 30, engagedMs: 85000 }],
          paths: [{ key: "/essays/the-second-loop", views: 30, sessions: 28, entries: 25, exits: 22, engagedMs: 92000 }],
          landings: [], landingPages: [], exits: [], journeys: [{ path: ["/", "/essays/:slug"], sessions: 10 }],
          topStarred: [], walk: { views: 20, starts: 12, finishes: 5 },
        };
        case "conversion": return {
          subscribe,
          funnel: { range: baseOverview.range, steps: [{ kind: "view", value: "*", sessions: 140 }, { kind: "event", value: "subscribe_submit", sessions: 3 }] },
        };
        case "retention": return { weeks: 4, start: "2026-12-01", cohorts: [{ cohort: "2026-12-14", weeks: [30, 6] }] };
        case "weekly_report": return weekly;
        case "outlets": return { days: 30, mcp, engagement: { firstDays: {}, totals: [], firstStarDevices: 5 }, events: baseOverview.events, filtered: baseOverview.filtered };
        case "brief": return {
          ...baseOverview,
          topChannels: [{ key: "search", sessions: 20, bounces: 19, engagedMs: 2500 }],
          topReferrers: [{ key: "google.com", sessions: 19, bounces: 19, engagedMs: 2500 }],
          topCountries: [{ key: "US", sessions: 30, bounces: 20, engagedMs: 12000 }],
          topOs: [{ key: "Linux", sessions: 18, bounces: 17, engagedMs: 2600 }],
          topRoutes: [{ key: "/essays/:slug", views: 45, sessions: 40 }],
          topPaths: [{ key: "/essays/the-second-loop", views: 30, sessions: 28 }],
          weekly, subscribe, mcp,
        };
      }
    },
    async queryCloudflare() {
      return {
        window: { from: "2026-12-17", to: "2026-12-23", host: "e-acc.ai", timeZone: "UTC+8" },
        daily: [{ day: "2026-12-23", uv: 41, returning: 26, pv: 289, sessions: 104, bounced: 72, disguisedUas: 430, disguisedLoads: 14374 }],
        assistants: [{ name: "ChatGPT-User", reads: 519, user: true, activeDays: 7 }],
        requests: { all: 500_000, verifiedBots: 65_000 },
      };
    },
  };
}

test("eacc-growth plugin manifest and mcp_config use only valid schema fields", () => {
  const pluginDir = path.join(REPO_ROOT, ".agents/plugins/eacc-growth");
  const manifest = JSON.parse(readFileSync(path.join(pluginDir, "plugin.json"), "utf8")) as Record<string, unknown>;
  const allowedKeys = new Set(["name", "displayName", "description", "version", "logo", "suggestedPrompts", "author", "homepage", "repository", "disabled"]);
  for (const key of Object.keys(manifest)) {
    assert.ok(allowedKeys.has(key), `unexpected top-level field in plugin.json: ${key}`);
  }
  assert.equal(manifest.name, "eacc-growth");
  assert.ok(Array.isArray(manifest.suggestedPrompts) && manifest.suggestedPrompts.length === 3);

  const mcpConfig = JSON.parse(readFileSync(path.join(pluginDir, "mcp_config.json"), "utf8")) as { mcpServers: Record<string, { command: string; args: string[] }> };
  assert.ok(mcpConfig.mcpServers["eacc-growth"], "server must be namespaced as eacc-growth");
  assert.equal(mcpConfig.mcpServers["eacc-growth"]!.command, "node");

  const rules = readFileSync(path.join(pluginDir, "rules/AGENTS.md"), "utf8");
  assert.ok(!rules.startsWith("---"), "plugin rules/AGENTS.md must not contain frontmatter");
  assert.match(rules, /eacc-growth/);
});

test("sanitizeSitePayload strips forbidden PII and secret keys recursively", () => {
  const cleaned = sanitizeSitePayload({
    ok: true,
    email: "secret@example.com",
    nested: [{ contact: "hidden@example.com", token: "abc", sessions: 12 }],
  }) as Record<string, unknown>;
  assert.equal("email" in cleaned, false);
  assert.deepEqual(cleaned.nested, [{ sessions: 12 }]);
});

test("shellSingleQuote prevents remote shell interpolation of $, backticks, and quotes", () => {
  const raw = JSON.stringify({ query: "overview", params: { referrer: "$(id)`uname`'quoted'" } });
  const quoted = shellSingleQuote(raw);
  assert.ok(quoted.startsWith("'") && quoted.endsWith("'"));
  assert.ok(quoted.includes("'\\''quoted'\\''"));
  assert.ok(quoted.includes("$(id)`uname`"));
});

test("all 9 eacc-growth MCP tools are read-only and return structured + cross-checked summaries", async () => {
  const server = buildGrowthMcpServer(fixtureDeps());
  const client = new Client({ name: "growth-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    const listed = await client.listTools();
    assert.deepEqual(listed.tools.map((t) => t.name).sort(), EXPECTED_TOOLS);
    for (const tool of listed.tools) {
      assert.equal(tool.annotations?.readOnlyHint, true, `${tool.name} must be readOnlyHint`);
      assert.equal(tool.annotations?.destructiveHint, false, `${tool.name} must not be destructive`);
    }

    for (const [name, args] of [
      ["growth_overview", { range: "7d" }],
      ["growth_acquisition", { range: "7d" }],
      ["growth_content", { range: "7d" }],
      ["growth_conversion", { days: "7" }],
      ["growth_retention", { weeks: 4 }],
      ["growth_weekly_report", { weeks: "4" }],
      ["growth_outlets", { days: "30" }],
      ["growth_cloudflare_traffic", { days: 7 }],
    ] as const) {
      const res = await client.callTool({ name, arguments: { ...args } });
      assert.notEqual(res.isError, true, `${name} should succeed`);
      assert.ok(res.structuredContent, `${name} should include structuredContent`);
      const text = (res.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
      assert.ok(text.length > 20, `${name} should return a readable markdown summary`);
    }

    const brief = await client.callTool({ name: "growth_brief", arguments: { range: "7d", include_cloudflare: true, cf_days: 7 } });
    assert.notEqual(brief.isError, true);
    const structured = brief.structuredContent as { crossChecks: string[]; cloudflare: unknown };
    assert.ok(structured.cloudflare, "brief includes Cloudflare cross-check data");
    assert.ok(structured.crossChecks.some((c) => c.includes("Google referrer discrepancy")), "flags google.com vs GSC discrepancy");
    assert.ok(structured.crossChecks.some((c) => c.includes("Linux bounce anomaly")), "flags high-bounce Linux cohort");
    assert.ok(structured.crossChecks.some((c) => c.includes("Cloudflare cross-check")), "includes CF cross-check summary");
  } finally {
    await client.close();
    await server.close();
  }
});

test("eacc-growth stdio server launches cleanly via mcp_config.json from both repo root and plugin dir", { timeout: 15_000 }, async () => {
  const mcpConfig = JSON.parse(readFileSync(path.join(REPO_ROOT, ".agents/plugins/eacc-growth/mcp_config.json"), "utf8")) as {
    mcpServers: { "eacc-growth": { command: string; args: string[] } };
  };
  const { command, args } = mcpConfig.mcpServers["eacc-growth"];
  for (const cwd of [REPO_ROOT, path.join(REPO_ROOT, ".agents/plugins/eacc-growth")]) {
    const transport = new StdioClientTransport({ command, args, cwd, stderr: "pipe" });
    const client = new Client({ name: "stdio-smoke", version: "1.0.0" });
    try {
      await client.connect(transport);
      const listed = await client.listTools();
      assert.deepEqual(listed.tools.map((t) => t.name).sort(), EXPECTED_TOOLS);
    } finally {
      await client.close();
    }
  }
});
