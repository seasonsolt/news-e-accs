// Strictly read-only growth/analytics/SEO query runner for eacc-growth MCP and CLI diagnostics.
// Calls @aihot/backend's existing read-only admin summary functions and emits PII-free JSON on stdout.
// Usage:
//   node --env-file-if-exists=.env scripts/growth-query.ts --query overview --params '{"range":"7d"}'
//   echo '{"query":"brief","params":{"range":"7d"}}' | node --env-file-if-exists=.env scripts/growth-query.ts --stdin
import { parseArgs } from "node:util";
import { mcpAnalyticsOverview, siteAnalyticsOverview, subscribeFunnel } from "@aihot/backend/admin/analytics";
import { growthFunnel, growthJourneys, growthOverview, growthRetention } from "@aihot/backend/admin/growth";
import { weeklyReadings } from "@aihot/backend/admin/metrics";
import { closeDb } from "@aihot/backend/db";

export type GrowthQueryName =
  | "overview"
  | "acquisition"
  | "content"
  | "conversion"
  | "retention"
  | "weekly_report"
  | "outlets"
  | "brief";

export type GrowthQueryParams = Record<string, string | undefined>;

function analyticsDays(range: string | undefined, explicitDays?: string): number {
  const n = Number(explicitDays);
  if (n === 7 || n === 30 || n === 90) return n;
  if (range === "today" || range === "yesterday" || range === "7d") return 7;
  if (range === "90d") return 90;
  return 30;
}

function weeklyCount(raw: string | undefined): number {
  const n = Number(raw);
  return n === 4 || n === 12 || n === 26 ? n : 12;
}

export async function runGrowthQuery(query: GrowthQueryName, params: GrowthQueryParams = {}): Promise<unknown> {
  const days = analyticsDays(params.range, params.days);
  switch (query) {
    case "overview": {
      const data = await growthOverview(params);
      return {
        range: data.range,
        filters: data.filters,
        goal: data.goal,
        since: data.since,
        hourly: data.hourly,
        totals: data.totals,
        previous: data.previous,
        series: data.series,
        previousSeries: data.previousSeries,
        events: data.events,
        filtered: data.filtered,
        live: data.live,
      };
    }
    case "acquisition": {
      const data = await growthOverview(params);
      return {
        range: data.range,
        filters: data.filters,
        totals: data.totals,
        previous: data.previous,
        filtered: data.filtered,
        channels: data.breakdowns.channel,
        referrers: data.breakdowns.referrer,
        utm_source: data.breakdowns.utm_source,
        utm_medium: data.breakdowns.utm_medium,
        utm_campaign: data.breakdowns.utm_campaign,
        countries: data.breakdowns.country,
        languages: data.breakdowns.language,
        browsers: data.breakdowns.browser,
        os: data.breakdowns.os,
        devices: data.breakdowns.device,
        visitor_type: data.breakdowns.visitor_type,
      };
    }
    case "content": {
      const [overview, journeys, site] = await Promise.all([
        growthOverview(params),
        growthJourneys(params),
        siteAnalyticsOverview(days),
      ]);
      return {
        range: overview.range,
        filters: overview.filters,
        totals: overview.totals,
        routes: overview.breakdowns.page,
        paths: overview.breakdowns.page_path,
        landings: overview.breakdowns.landing,
        landingPages: overview.breakdowns.landing_page,
        exits: overview.breakdowns.exit,
        journeys: journeys.journeys,
        topStarred: site.engagement.topStarred,
        walk: site.engagement.walk,
      };
    }
    case "conversion": {
      const [subscribe, funnel] = await Promise.all([
        subscribeFunnel(days),
        growthFunnel(params),
      ]);
      return { subscribe, funnel };
    }
    case "retention": {
      return growthRetention(params);
    }
    case "weekly_report": {
      return weeklyReadings(weeklyCount(params.weeks));
    }
    case "outlets": {
      const [site, overview] = await Promise.all([
        siteAnalyticsOverview(days),
        growthOverview({ range: params.range ?? (days === 7 ? "7d" : days === 90 ? "90d" : "28d") }),
      ]);
      return {
        days: site.days,
        mcp: site.mcp,
        engagement: {
          firstDays: site.engagement.firstDays,
          totals: site.engagement.totals,
          firstStarDevices: site.engagement.firstStarDevices,
        },
        events: overview.events,
        filtered: overview.filtered,
      };
    }
    case "brief": {
      const range = params.range ?? "7d";
      const briefDays = analyticsDays(range, params.days);
      const [overview, weekly, subscribe, mcp] = await Promise.all([
        growthOverview({ ...params, range }),
        weeklyReadings(4),
        subscribeFunnel(briefDays),
        mcpAnalyticsOverview(briefDays),
      ]);
      return {
        range: overview.range,
        totals: overview.totals,
        previous: overview.previous,
        live: overview.live,
        filtered: overview.filtered,
        events: overview.events,
        topChannels: overview.breakdowns.channel.slice(0, 10),
        topReferrers: overview.breakdowns.referrer.slice(0, 15),
        topCountries: overview.breakdowns.country.slice(0, 10),
        topOs: overview.breakdowns.os.slice(0, 8),
        topRoutes: overview.breakdowns.page.slice(0, 15),
        topPaths: overview.breakdowns.page_path.slice(0, 15),
        weekly,
        subscribe,
        mcp,
      };
    }
    default:
      throw new Error(`Unknown growth query: ${String(query)}`);
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      query: { type: "string" },
      params: { type: "string" },
      stdin: { type: "boolean", default: false },
    },
  });
  try {
    let query = values.query as GrowthQueryName | undefined;
    let params: GrowthQueryParams = values.params ? (JSON.parse(values.params) as GrowthQueryParams) : {};
    if (values.stdin) {
      const payload = JSON.parse(await readStdin()) as { query?: GrowthQueryName; params?: GrowthQueryParams };
      query = payload.query ?? query;
      params = payload.params ?? params;
    }
    if (!query) throw new Error("Missing --query or stdin query");
    const result = await runGrowthQuery(query, params);
    process.stdout.write(JSON.stringify(result) + "\n");
  } finally {
    await closeDb();
  }
}
