// Read-only data channel runner for the project-level eacc-growth MCP server.
// Channels:
// 1. Site 7-dashboard analytics (default: ssh -x mini against live ~/eacc-site/current; optional local DATABASE_URL mode).
// 2. Cloudflare raw HTTP request log summary via .claude/skills/traffic-metrics/cf-traffic.ts --json.
// Never reads or returns subscriber emails, contact info, cookies, or secrets.
import { execFile, execFileSync } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import type { GrowthQueryName, GrowthQueryParams } from "../../scripts/growth-query.ts";

const execFileAsync = promisify(execFile);

export const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const CF_SCRIPT = path.join(REPO_ROOT, ".claude/skills/traffic-metrics/cf-traffic.ts");
const LOCAL_QUERY_SCRIPT = path.join(REPO_ROOT, "scripts/growth-query.ts");

const MAX_BUFFER = 32 * 1024 * 1024;
const SITE_TIMEOUT_MS = 45_000;
const CF_TIMEOUT_MS = 240_000;
const CF_CACHE_TTL_MS = 5 * 60_000;

export interface GrowthRunnerConfig {
  mode: "ssh" | "local";
  sshHost: string;
  sshDir: string;
  sshNode: string;
  sshEnv: string;
  cfZone?: string;
  cfHost?: string;
}

function readGitConfig(key: string): string | null {
  try {
    const out = execFileSync("git", ["-C", REPO_ROOT, "config", "--get", key], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return out || null;
  } catch {
    return null;
  }
}

export function resolveRunnerConfig(env: NodeJS.ProcessEnv = process.env): GrowthRunnerConfig {
  const mode = env.EACC_GROWTH_MODE === "local" ? "local" : "ssh";
  const sshHost = env.EACC_GROWTH_SSH_HOST?.trim() || readGitConfig("eacc.deployHost") || "mini";
  const sshDir = env.EACC_GROWTH_SSH_DIR?.trim() || "~/eacc-site/current";
  const sshNode = env.EACC_GROWTH_SSH_NODE?.trim() || "/opt/homebrew/opt/node@24/bin/node";
  const sshEnv = env.EACC_GROWTH_SSH_ENV?.trim() || "$HOME/.config/eacc-site/env";
  return {
    mode,
    sshHost,
    sshDir,
    sshNode,
    sshEnv,
    ...(env.CLOUDFLARE_ZONE_ID ? { cfZone: env.CLOUDFLARE_ZONE_ID } : {}),
    ...(env.EACC_GROWTH_CF_HOST ? { cfHost: env.EACC_GROWTH_CF_HOST } : {}),
  };
}

/** Forbidden PII/secret property names that must never leave the read-only growth layer. */
const FORBIDDEN_KEYS = new Set([
  "email", "emails", "contact", "password", "token", "secret", "apiKey", "api_key",
  "databaseUrl", "database_url", "resendApiKey", "cookie", "authorization",
]);

/** Defensive sanitizer verifying no subscriber PII or secret field slips into site query outputs. */
export function sanitizeSitePayload<T>(value: T): T {
  const visit = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(visit);
    if (!node || typeof node !== "object") return node;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      out[k] = visit(v);
    }
    return out;
  };
  return visit(value) as T;
}

/**
 * Plain-JS ESM query script executed on the remote live directory when scripts/growth-query.ts
 * is not yet deployed there. Calls the exact same @aihot/backend/admin/* read-only functions.
 */
function buildInlineRemoteScript(query: GrowthQueryName, params: GrowthQueryParams): string {
  const reqJson = JSON.stringify({ query, params });
  return `
import { mcpAnalyticsOverview, siteAnalyticsOverview, subscribeFunnel } from "@aihot/backend/admin/analytics";
import { growthFunnel, growthJourneys, growthOverview, growthRetention } from "@aihot/backend/admin/growth";
import { weeklyReadings } from "@aihot/backend/admin/metrics";
import { closeDb } from "@aihot/backend/db";

const req = ${reqJson};
const p = req.params || {};
const days = (() => {
  const n = Number(p.days);
  if (n === 7 || n === 30 || n === 90) return n;
  if (p.range === "today" || p.range === "yesterday" || p.range === "7d") return 7;
  if (p.range === "90d") return 90;
  return 30;
})();
const weeks = [4, 12, 26].includes(Number(p.weeks)) ? Number(p.weeks) : 12;

async function run() {
  switch (req.query) {
    case "overview": {
      const d = await growthOverview(p);
      return { range: d.range, filters: d.filters, goal: d.goal, since: d.since, hourly: d.hourly, totals: d.totals, previous: d.previous, series: d.series, previousSeries: d.previousSeries, events: d.events, filtered: d.filtered, live: d.live };
    }
    case "acquisition": {
      const d = await growthOverview(p);
      return { range: d.range, filters: d.filters, totals: d.totals, previous: d.previous, filtered: d.filtered, channels: d.breakdowns.channel, referrers: d.breakdowns.referrer, utm_source: d.breakdowns.utm_source, utm_medium: d.breakdowns.utm_medium, utm_campaign: d.breakdowns.utm_campaign, countries: d.breakdowns.country, languages: d.breakdowns.language, browsers: d.breakdowns.browser, os: d.breakdowns.os, devices: d.breakdowns.device, visitor_type: d.breakdowns.visitor_type };
    }
    case "content": {
      const [o, j, s] = await Promise.all([growthOverview(p), growthJourneys(p), siteAnalyticsOverview(days)]);
      return { range: o.range, filters: o.filters, totals: o.totals, routes: o.breakdowns.page, paths: o.breakdowns.page_path, landings: o.breakdowns.landing, landingPages: o.breakdowns.landing_page, exits: o.breakdowns.exit, journeys: j.journeys, topStarred: s.engagement.topStarred, walk: s.engagement.walk };
    }
    case "conversion": {
      const [subscribe, funnel] = await Promise.all([subscribeFunnel(days), growthFunnel(p)]);
      return { subscribe, funnel };
    }
    case "retention":
      return growthRetention(p);
    case "weekly_report":
      return weeklyReadings(weeks);
    case "outlets": {
      const [s, o] = await Promise.all([siteAnalyticsOverview(days), growthOverview({ range: p.range ?? (days === 7 ? "7d" : days === 90 ? "90d" : "28d") })]);
      return { days: s.days, mcp: s.mcp, engagement: { firstDays: s.engagement.firstDays, totals: s.engagement.totals, firstStarDevices: s.engagement.firstStarDevices }, events: o.events, filtered: o.filtered };
    }
    case "brief": {
      const range = p.range ?? "7d";
      const bd = [7, 30, 90].includes(Number(p.days)) ? Number(p.days) : (range === "today" || range === "yesterday" || range === "7d" ? 7 : range === "90d" ? 90 : 30);
      const [o, weekly, subscribe, mcp] = await Promise.all([growthOverview({ ...p, range }), weeklyReadings(4), subscribeFunnel(bd), mcpAnalyticsOverview(bd)]);
      return { range: o.range, totals: o.totals, previous: o.previous, live: o.live, filtered: o.filtered, events: o.events, topChannels: o.breakdowns.channel.slice(0, 10), topReferrers: o.breakdowns.referrer.slice(0, 15), topCountries: o.breakdowns.country.slice(0, 10), topOs: o.breakdowns.os.slice(0, 8), topRoutes: o.breakdowns.page.slice(0, 15), topPaths: o.breakdowns.page_path.slice(0, 15), weekly, subscribe, mcp };
    }
    default:
      throw new Error("Unknown query: " + req.query);
  }
}

try {
  process.stdout.write(JSON.stringify(await run()) + "\\n");
} finally {
  await closeDb();
}
`;
}

function execWithStdin(cmd: string, args: string[], input: string, opts: { cwd?: string; timeout: number }): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { cwd: opts.cwd, encoding: "utf8", maxBuffer: MAX_BUFFER, timeout: opts.timeout }, (err, stdout, stderr) => {
      if (err) {
        const detail = (stderr || stdout || err.message).trim().slice(0, 800);
        reject(new Error(`${cmd} failed: ${detail}`));
        return;
      }
      resolve(stdout);
    });
    child.stdin?.end(input);
  });
}

function parseLastJson(raw: string): unknown {
  const lines = raw.trim().split("\n").map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i]!.startsWith("{") || lines[i]!.startsWith("[")) {
      return JSON.parse(lines[i]!);
    }
  }
  return JSON.parse(raw);
}

export interface CloudflareTrafficParams {
  days: number;
  until?: string;
  host?: string;
  zone?: string;
}

export interface GrowthDataDeps {
  querySite: (query: GrowthQueryName, params?: GrowthQueryParams) => Promise<unknown>;
  queryCloudflare: (params: CloudflareTrafficParams) => Promise<unknown>;
}

/** Strict allowlist for remote host aliases to prevent argument injection via env. */
const SAFE_HOST = /^[a-zA-Z0-9._@-]{1,128}$/;

/** POSIX single-quote escaping so remote shells never expand $, backticks, or ! inside JSON params. */
export function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function createGrowthDeps(cfg: GrowthRunnerConfig = resolveRunnerConfig()): GrowthDataDeps {
  const cfCache = new Map<string, { at: number; data: unknown }>();
  return {
    async querySite(query, params = {}) {
      const cleanParams: GrowthQueryParams = {};
      for (const [k, v] of Object.entries(params)) {
        if (typeof v === "string" && v.length > 0) cleanParams[k] = v;
      }
      let stdout: string;
      if (cfg.mode === "local") {
        stdout = await execWithStdin(
          process.execPath,
          ["--env-file-if-exists=.env", LOCAL_QUERY_SCRIPT, "--stdin"],
          JSON.stringify({ query, params: cleanParams }),
          { cwd: REPO_ROOT, timeout: SITE_TIMEOUT_MS },
        );
      } else {
        if (!SAFE_HOST.test(cfg.sshHost)) throw new Error(`Invalid SSH host alias: ${cfg.sshHost}`);
        // Use scripts/growth-query.ts on the remote build when deployed; otherwise run the identical
        // read-only ESM script over stdin so live data works immediately even before deploying.
        const payloadJson = JSON.stringify({ query, params: cleanParams });
        const remoteCmd = [
          `cd ${cfg.sshDir}`,
          `&& if [ -f scripts/growth-query.ts ]; then`,
          `${cfg.sshNode} --env-file="${cfg.sshEnv}" scripts/growth-query.ts --stdin`,
          `<<< ${shellSingleQuote(payloadJson)};`,
          `else`,
          `${cfg.sshNode} --env-file="${cfg.sshEnv}" --input-type=module -;`,
          `fi`,
        ].join(" ");
        stdout = await execWithStdin(
          "ssh",
          ["-x", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", cfg.sshHost, remoteCmd],
          buildInlineRemoteScript(query, cleanParams),
          { timeout: SITE_TIMEOUT_MS },
        );
      }
      return sanitizeSitePayload(parseLastJson(stdout));
    },

    async queryCloudflare(params) {
      const days = Math.min(30, Math.max(1, Math.trunc(params.days || 7)));
      const key = JSON.stringify({ days, until: params.until ?? null, host: params.host ?? cfg.cfHost ?? null, zone: params.zone ?? cfg.cfZone ?? null });
      const hit = cfCache.get(key);
      if (hit && Date.now() - hit.at < CF_CACHE_TTL_MS) return hit.data;
      const args = [CF_SCRIPT, "--days", String(days), "--json"];
      if (params.until) args.push("--until", params.until);
      if (params.host ?? cfg.cfHost) args.push("--host", (params.host ?? cfg.cfHost)!);
      if (params.zone ?? cfg.cfZone) args.push("--zone", (params.zone ?? cfg.cfZone)!);
      const { stdout } = await execFileAsync(process.execPath, args, {
        cwd: REPO_ROOT,
        encoding: "utf8",
        maxBuffer: MAX_BUFFER,
        timeout: CF_TIMEOUT_MS,
      });
      const data = JSON.parse(stdout);
      cfCache.set(key, { at: Date.now(), data });
      return data;
    },
  };
}
