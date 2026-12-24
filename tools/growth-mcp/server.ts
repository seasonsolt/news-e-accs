// Project-level strictly read-only MCP server for e-acc.ai growth, SEO, conversion, MCP outlets,
// and Cloudflare anti-bot traffic verification. Communicates over stdio (no browser login, no cookies).
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { createGrowthDeps, type GrowthDataDeps } from "./runner.ts";

const ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const RANGE_ENUM = z.enum(["today", "yesterday", "7d", "28d", "90d", "custom"]).default("7d");

const FILTER_FIELDS = {
  range: RANGE_ENUM.describe("Date range: today, yesterday, 7d (default), 28d, 90d, or custom (requires from & to)."),
  from: z.string().regex(DATE_RE).optional().describe("Custom start date (YYYY-MM-DD, Asia/Taipei). Used with range=custom."),
  to: z.string().regex(DATE_RE).optional().describe("Custom end date (YYYY-MM-DD, Asia/Taipei). Used with range=custom."),
  channel: z.string().max(64).optional().describe("Filter by channel: direct, search, ai, social, email, referral, share, paid."),
  referrer: z.string().max(120).optional().describe("Filter by referring host (e.g. google.com, t.co)."),
  country: z.string().max(8).optional().describe("Filter by 2-letter country code (e.g. US, CN, SG)."),
  os: z.string().max(32).optional().describe("Filter by OS (macOS, Windows, Linux, iOS, Android, Other)."),
  device: z.enum(["desktop", "mobile", "tablet"]).optional().describe("Filter by device class."),
  visitor_type: z.enum(["new", "returning"]).optional().describe("Filter by new or returning visitors."),
  page: z.string().max(120).optional().describe("Filter sessions that viewed a route (e.g. /essays/:slug, /pricing)."),
};

function ok(text: string, data: Record<string, unknown>) {
  return { content: [{ type: "text" as const, text }], structuredContent: data };
}

function fail(code: string, message: string) {
  return { content: [{ type: "text" as const, text: `[${code}] ${message}` }], structuredContent: { error: { code, message } }, isError: true };
}

function pct(num: number, den: number): string {
  return den > 0 ? `${((num / den) * 100).toFixed(1)}%` : "0.0%";
}

function deltaPct(cur: number, prev: number): string {
  if (!prev) return cur ? "+∞" : "0.0%";
  const d = ((cur - prev) / prev) * 100;
  return `${d >= 0 ? "+" : ""}${d.toFixed(1)}%`;
}

function sec(ms: number, count: number): string {
  return count > 0 ? `${(ms / count / 1000).toFixed(1)}s` : "0.0s";
}

function compactParams(args: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(args)) {
    if (v === undefined || v === null || v === "") continue;
    out[k] = String(v);
  }
  return out;
}

function summarizeOverview(d: any): string {
  const t = d.totals;
  const p = d.previous;
  const filteredTotal = (d.filtered ?? []).reduce((n: number, r: any) => n + Number(r.count || 0), 0);
  const filteredParts = (d.filtered ?? []).filter((r: any) => r.count > 0).map((r: any) => `${r.reason}=${r.count}`).join(", ");
  const lines = [
    `## Growth Overview (${d.range.from} → ${d.range.to}, ${d.range.days}d)`,
    `- **UV**: ${t.visitors} (${deltaPct(t.visitors, p.visitors)} vs prev ${p.visitors}) | **New UV**: ${t.newVisitors}`,
    `- **Sessions**: ${t.sessions} (${deltaPct(t.sessions, p.sessions)}) | **PV**: ${t.views} (${deltaPct(t.views, p.views)})`,
    `- **Bounce rate**: ${pct(t.bounces, t.sessions)} (prev ${pct(p.bounces, p.sessions)}) | **Engaged sessions**: ${t.engagedSessions} (${pct(t.engagedSessions, t.sessions)})`,
    `- **Avg engaged time**: ${sec(t.engagedMs, t.sessions)} (prev ${sec(p.engagedMs, p.sessions)}) | **Goal (${d.goal})**: ${t.conversions}`,
    `- **Live (5m)**: ${d.live?.visitors ?? 0} UV / ${d.live?.sessions ?? 0} sessions`,
    `- **Filtered automated/owner views**: ${filteredTotal} (${filteredParts || "none"})`,
  ];
  if (Array.isArray(d.events) && d.events.length) {
    lines.push(`- **Top events**: ${d.events.slice(0, 8).map((e: any) => `${e.key}=${e.count}`).join(", ")}`);
  }
  return lines.join("\n");
}

function summarizeWeekly(w: any): string {
  const rows = w.rows ?? [];
  const lines = [`## Weekly Report (${rows.length} weeks, GSC enabled=${Boolean(w.searchConsole?.enabled)})`, ""];
  lines.push("| Week | Views | Subs | Signups | Confirms | GSC Clicks | GSC Impr | Indexed/Inspected |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|");
  for (const r of rows.slice(0, 12)) {
    const sc = r.search;
    lines.push(`| ${r.week}${r.partial ? "*" : ""} | ${r.views} | ${r.subscribers} | ${r.signups} | ${r.confirmations} | ${sc ? sc.clicks : "-"} | ${sc ? sc.impressions : "-"} | ${sc ? `${sc.indexed}/${sc.inspected}` : "-"} |`);
  }
  const latestSc = rows.find((r: any) => r.search)?.search;
  if (latestSc?.sections) {
    const secSummary = Object.entries(latestSc.sections)
      .map(([k, v]: [string, any]) => `${k}: ${v.indexed}/${v.inspected} (${v.clicks}c/${v.impressions}i)`)
      .join(" | ");
    if (secSummary) lines.push("", `**Latest GSC sections**: ${secSummary}`);
  }
  return lines.join("\n");
}

function summarizeCloudflare(cf: any): string {
  const daily = cf.daily ?? [];
  const totUv = daily.reduce((n: number, d: any) => n + Number(d.uv || 0), 0);
  const totPv = daily.reduce((n: number, d: any) => n + Number(d.pv || 0), 0);
  const totSessions = daily.reduce((n: number, d: any) => n + Number(d.sessions || 0), 0);
  const totBounced = daily.reduce((n: number, d: any) => n + Number(d.bounced || 0), 0);
  const totDisguised = daily.reduce((n: number, d: any) => n + Number(d.disguisedLoads || 0), 0);
  const lines = [
    `## Cloudflare Traffic (${cf.window?.from} → ${cf.window?.to}, ${cf.window?.host})`,
    `- **Sum daily human UVs**: ${totUv} | **PV**: ${totPv} | **Sessions**: ${totSessions} (bounce ${pct(totBounced, totSessions)})`,
    `- **Disguised browser-UA loads**: ${totDisguised} | **Total requests**: ${cf.requests?.all ?? 0} (verified bots ${cf.requests?.verifiedBots ?? 0})`,
  ];
  if (Array.isArray(cf.assistants) && cf.assistants.length) {
    lines.push(`- **Top AI assistants**: ${cf.assistants.slice(0, 6).map((a: any) => `${a.name}=${a.reads}`).join(", ")}`);
  }
  return lines.join("\n");
}

function buildCrossChecks(siteBrief: any, cf: any | null): string[] {
  const notes: string[] = [];
  const t = siteBrief.totals ?? {};
  const filteredTotal = (siteBrief.filtered ?? []).reduce((n: number, r: any) => n + Number(r.count || 0), 0);
  if (filteredTotal > (t.views || 0) * 5) {
    notes.push(`High bot pressure: filtered views (${filteredTotal}) are ${(filteredTotal / Math.max(1, t.views || 0)).toFixed(1)}× counted human PV (${t.views}).`);
  }
  const googleRef = (siteBrief.topReferrers ?? []).find((r: any) => r.key === "google.com");
  const latestGsc = (siteBrief.weekly?.rows ?? []).find((r: any) => r.search)?.search;
  if (googleRef && latestGsc && googleRef.sessions >= 5 && googleRef.sessions > latestGsc.clicks * 3) {
    notes.push(`Google referrer discrepancy: site logged ${googleRef.sessions} google.com sessions (${pct(googleRef.bounces, googleRef.sessions)} bounce, avg ${sec(googleRef.engagedMs * googleRef.sessions, googleRef.sessions)}) vs GSC latest full week ${latestGsc.clicks} clicks — check for spoofed-referrer headless traffic.`);
  }
  const linux = (siteBrief.topOs ?? []).find((r: any) => r.key === "Linux");
  if (linux && linux.sessions >= 10 && linux.bounces / linux.sessions >= 0.85) {
    notes.push(`Linux bounce anomaly: ${linux.sessions} sessions with ${pct(linux.bounces, linux.sessions)} bounce rate.`);
  }
  if (cf && Array.isArray(cf.daily)) {
    const cfPv = cf.daily.reduce((n: number, d: any) => n + Number(d.pv || 0), 0);
    const cfDisguised = cf.daily.reduce((n: number, d: any) => n + Number(d.disguisedLoads || 0), 0);
    notes.push(`Cloudflare cross-check (${cf.window?.from} → ${cf.window?.to}): CF true-reader PV=${cfPv}, disguised-UA loads=${cfDisguised}, verified bots=${cf.requests?.verifiedBots ?? 0}/${cf.requests?.all ?? 0}.`);
  }
  return notes;
}

export function buildGrowthMcpServer(deps: GrowthDataDeps = createGrowthDeps()): McpServer {
  const server = new McpServer(
    { name: "eacc-growth", version: "1.0.0" },
    {
      capabilities: { tools: { listChanged: false } },
      instructions: "Read-only growth analytics, Search Console, newsletter funnel, public MCP usage, and Cloudflare anti-bot traffic tools for e-acc.ai. Always cross-verify UV/PV against GSC clicks, filtered bot counts, and Cloudflare true-reader traffic.",
    },
  );

  const safe = <A>(tool: string, fn: (args: A) => Promise<ReturnType<typeof ok> | ReturnType<typeof fail>>) => async (args: A) => {
    try {
      return await fn(args);
    } catch (error) {
      return fail("query_failed", `${tool} failed: ${(error as Error).message}`);
    }
  };

  server.registerTool(
    "growth_overview",
    {
      description: "Read-only site traffic overview: UV, new UV, sessions, PV, bounce rate, engaged time, live readers, period comparison, daily/hourly series, top events, and filtered bot counts.",
      inputSchema: z.object({ ...FILTER_FIELDS, goal: z.string().max(48).optional().describe("Optional goal event (default subscribe_success).") }),
      annotations: ANNOTATIONS,
    },
    safe("growth_overview", async (args) => {
      const data = await deps.querySite("overview", compactParams(args)) as Record<string, unknown>;
      return ok(summarizeOverview(data), data);
    }),
  );

  server.registerTool(
    "growth_acquisition",
    {
      description: "Read-only acquisition breakdown: channels, referrers, UTM tags, countries, languages, browsers, OS, devices, and new vs returning visitors.",
      inputSchema: z.object(FILTER_FIELDS),
      annotations: ANNOTATIONS,
    },
    safe("growth_acquisition", async (args) => {
      const data = await deps.querySite("acquisition", compactParams(args)) as Record<string, any>;
      const top = (arr: any[], n = 6) => (arr ?? []).slice(0, n).map((r) => `${r.key || "(direct)"}=${r.sessions} (${pct(r.bounces, r.sessions)} bounce)`).join(", ");
      const text = [
        `## Acquisition (${data.range.from} → ${data.range.to})`,
        `- **Channels**: ${top(data.channels)}`,
        `- **Referrers**: ${top(data.referrers, 8)}`,
        `- **Countries**: ${top(data.countries, 8)}`,
        `- **OS**: ${top(data.os, 6)}`,
        `- **Devices**: ${top(data.devices, 4)}`,
      ].join("\n");
      return ok(text, data);
    }),
  );

  server.registerTool(
    "growth_content",
    {
      description: "Read-only content performance: top routes, top exact paths, landings, exits, reading journeys, most starred items, and chronicle walk funnel.",
      inputSchema: z.object({ ...FILTER_FIELDS, depth: z.number().int().min(2).max(6).optional().describe("Journey depth (2–6, default 4).") }),
      annotations: ANNOTATIONS,
    },
    safe("growth_content", async (args) => {
      const data = await deps.querySite("content", compactParams(args)) as Record<string, any>;
      const routes = (data.routes ?? []).slice(0, 10).map((r: any) => `${r.key} (${r.views}v/${r.sessions}s)`).join(", ");
      const paths = (data.paths ?? []).slice(0, 8).map((r: any) => `${r.key} (${r.views}v)`).join(", ");
      const text = [
        `## Content Performance (${data.range.from} → ${data.range.to})`,
        `- **Top routes**: ${routes || "none"}`,
        `- **Top exact paths**: ${paths || "none"}`,
        `- **Chronicle walk**: views=${data.walk?.views ?? 0}, starts=${data.walk?.starts ?? 0}, finishes=${data.walk?.finishes ?? 0}`,
      ].join("\n");
      return ok(text, data);
    }),
  );

  server.registerTool(
    "growth_conversion",
    {
      description: "Read-only subscribe funnel (view/submit/success/error/confirmed/dismiss by source & locale, zero emails) and customizable session step funnel.",
      inputSchema: z.object({
        ...FILTER_FIELDS,
        days: z.enum(["7", "30", "90"]).optional().describe("Subscribe funnel window in days (7, 30, or 90)."),
        steps: z.string().max(400).optional().describe("Optional comma-separated funnel steps (e.g. view:*,event:subscribe_view,event:subscribe_submit,event:subscribe_success)."),
      }),
      annotations: ANNOTATIONS,
    },
    safe("growth_conversion", async (args) => {
      const data = await deps.querySite("conversion", compactParams(args)) as Record<string, any>;
      const totals: Record<string, number> = {};
      for (const row of data.subscribe?.totals ?? []) totals[row.event] = (totals[row.event] ?? 0) + Number(row.count || 0);
      const stepLine = (data.funnel?.steps ?? []).map((s: any) => `${s.kind}:${s.value}=${s.sessions}`).join(" → ");
      const text = [
        `## Conversion & Subscribe Funnel (${data.subscribe?.days ?? 30}d)`,
        `- **Subscribe events**: view=${totals.subscribe_view ?? 0}, submit=${totals.subscribe_submit ?? 0}, success=${totals.subscribe_success ?? 0}, confirmed=${totals.subscribe_confirmed ?? 0}, error=${totals.subscribe_error ?? 0}, dismiss=${totals.subscribe_dismiss ?? 0}`,
        `- **Session funnel**: ${stepLine || "n/a"}`,
      ].join("\n");
      return ok(text, data);
    }),
  );

  server.registerTool(
    "growth_retention",
    {
      description: "Read-only weekly returning-reader cohort retention table (anonymous browser-date cohorts, no cookies).",
      inputSchema: z.object({
        weeks: z.number().int().min(4).max(26).default(8).describe("Number of weekly cohorts (4–26, default 8)."),
        channel: FILTER_FIELDS.channel,
        country: FILTER_FIELDS.country,
        os: FILTER_FIELDS.os,
        device: FILTER_FIELDS.device,
      }),
      annotations: ANNOTATIONS,
    },
    safe("growth_retention", async (args) => {
      const data = await deps.querySite("retention", compactParams(args)) as Record<string, any>;
      const lines = [`## Weekly Retention (${data.weeks} cohorts since ${data.start})`, ""];
      for (const c of (data.cohorts ?? []).slice(-8)) {
        const w0 = c.weeks?.[0] ?? 0;
        const w1 = c.weeks?.[1];
        lines.push(`- **${c.cohort}**: W0=${w0}${w1 !== undefined ? `, W1=${w1} (${pct(w1, w0)})` : ""} | all=[${(c.weeks ?? []).join(", ")}]`);
      }
      return ok(lines.join("\n"), data);
    }),
  );

  server.registerTool(
    "growth_weekly_report",
    {
      description: "Read-only weekly metrics report: page views by section, active subscribers/signups/confirmations, distribution channels (?via=newsletter/share), and Google Search Console (clicks, impressions, indexed/inspected by section, top page×query).",
      inputSchema: z.object({
        weeks: z.enum(["4", "12", "26"]).default("12").describe("Weeks to include: 4, 12 (default), or 26."),
      }),
      annotations: ANNOTATIONS,
    },
    safe("growth_weekly_report", async (args) => {
      const data = await deps.querySite("weekly_report", { weeks: args.weeks }) as Record<string, unknown>;
      return ok(summarizeWeekly(data), data);
    }),
  );

  server.registerTool(
    "growth_outlets",
    {
      description: "Read-only machine outlet & engagement report: public MCP tool call counts, success/error rates, latency, error outcomes, daily MCP calls, and site interaction totals.",
      inputSchema: z.object({
        days: z.enum(["7", "30", "90"]).default("30").describe("Window in days: 7, 30 (default), or 90."),
      }),
      annotations: ANNOTATIONS,
    },
    safe("growth_outlets", async (args) => {
      const data = await deps.querySite("outlets", { days: args.days }) as Record<string, any>;
      const m = data.mcp?.totals ?? {};
      const tools = (data.mcp?.tools ?? []).map((t: any) => `${t.tool}: ${t.calls} (${t.successes} ok, ${t.errors} err, ${pct(t.successes, t.calls)})`).join("\n  - ");
      const errs = (data.mcp?.errors ?? []).map((e: any) => `${e.outcome}=${e.calls}`).join(", ");
      const text = [
        `## Public MCP & Outlets (${data.days}d)`,
        `- **MCP tool calls**: ${m.calls ?? 0} (${m.successes ?? 0} ok, ${m.errors ?? 0} err, ${pct(m.successes ?? 0, m.calls ?? 0)}, avg ${(m.averageMs ?? 0).toFixed(1)}ms, active ${m.activeDays ?? 0}/${data.days}d)`,
        `- **Protocol**: initialize=${m.initializes ?? 0}, tools/list=${m.discoveries ?? 0}, own checks=${m.checks ?? 0}`,
        `- **Error breakdown**: ${errs || "none"}`,
        tools ? `- **By tool**:\n  - ${tools}` : "- **By tool**: none",
      ].join("\n");
      return ok(text, data);
    }),
  );

  server.registerTool(
    "growth_cloudflare_traffic",
    {
      description: "Read-only Cloudflare HTTP request log analysis (via local cf CLI): true human readers vs disguised browser-UA crawlers, verified bots, AI assistants/agents, and machine outlets.",
      inputSchema: z.object({
        days: z.number().int().min(1).max(30).default(7).describe("Number of completed Asia/Taipei days to query (1–30, default 7)."),
        until: z.string().regex(DATE_RE).optional().describe("End date YYYY-MM-DD (defaults to yesterday in UTC+8)."),
      }),
      annotations: ANNOTATIONS,
    },
    safe("growth_cloudflare_traffic", async (args) => {
      const data = await deps.queryCloudflare({ days: args.days, until: args.until }) as Record<string, unknown>;
      return ok(summarizeCloudflare(data), data);
    }),
  );

  server.registerTool(
    "growth_brief",
    {
      description: "One-shot read-only growth brief aggregating site overview, GSC weekly report, top content, subscribe funnel, public MCP health, and Cloudflare anti-bot cross-verification.",
      inputSchema: z.object({
        range: z.enum(["today", "yesterday", "7d", "28d", "90d"]).default("7d").describe("Site analytics range (default 7d)."),
        include_cloudflare: z.boolean().default(true).describe("Include Cloudflare raw request log cross-check (default true)."),
        cf_days: z.number().int().min(1).max(14).default(7).describe("Cloudflare days to query when include_cloudflare=true (default 7)."),
      }),
      annotations: ANNOTATIONS,
    },
    safe("growth_brief", async (args) => {
      const [siteBrief, cfResult] = await Promise.all([
        deps.querySite("brief", { range: args.range }) as Promise<Record<string, any>>,
        args.include_cloudflare
          ? deps.queryCloudflare({ days: args.cf_days }).then((data) => ({ data, error: null as string | null }), (err) => ({ data: null, error: (err as Error).message }))
          : Promise.resolve({ data: null, error: null as string | null }),
      ]);
      const crossChecks = buildCrossChecks(siteBrief, cfResult.data);
      const mcpTotals = siteBrief.mcp?.totals ?? {};
      const subTotals: Record<string, number> = {};
      for (const row of siteBrief.subscribe?.totals ?? []) subTotals[row.event] = (subTotals[row.event] ?? 0) + Number(row.count || 0);
      const sections = [
        summarizeOverview(siteBrief),
        "",
        summarizeWeekly(siteBrief.weekly ?? { rows: [] }),
        "",
        `## Subscribe Funnel (${siteBrief.subscribe?.days ?? 7}d)`,
        `view=${subTotals.subscribe_view ?? 0}, submit=${subTotals.subscribe_submit ?? 0}, success=${subTotals.subscribe_success ?? 0}, confirmed=${subTotals.subscribe_confirmed ?? 0}, error=${subTotals.subscribe_error ?? 0}`,
        "",
        `## Public MCP (${siteBrief.subscribe?.days ?? 7}d)`,
        `calls=${mcpTotals.calls ?? 0}, ok=${mcpTotals.successes ?? 0} (${pct(mcpTotals.successes ?? 0, mcpTotals.calls ?? 0)}), errors=${mcpTotals.errors ?? 0}`,
      ];
      if (cfResult.data) sections.push("", summarizeCloudflare(cfResult.data));
      else if (cfResult.error) sections.push("", `## Cloudflare Traffic\nUnavailable: ${cfResult.error}`);
      if (crossChecks.length) sections.push("", "## Cross-Verification Notes", ...crossChecks.map((c) => `- ${c}`));
      return ok(sections.join("\n"), {
        site: siteBrief,
        cloudflare: cfResult.data,
        ...(cfResult.error ? { cloudflareError: cfResult.error } : {}),
        crossChecks,
      });
    }),
  );

  return server;
}

export function startStdioServer(deps: GrowthDataDeps = createGrowthDeps()) {
  return serveStdio(() => buildGrowthMcpServer(deps));
}

if (import.meta.main) {
  startStdioServer();
}
