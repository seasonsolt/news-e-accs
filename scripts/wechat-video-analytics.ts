// Read-only WeChat Channels (视频号助手) analytics collector + weekly AI review for the daily 「AI 早报」 videos.
//
// Safety rules (strictly enforced):
//   1. Read-only: only navigates (page.goto / scroll) to the statistic and post-list pages; never clicks publish, edit,
//      delete or any other control.
//   2. Never bypasses login, QR codes or CAPTCHAs. On an expired session it records an `authRequired` baseline snapshot,
//      still writes the report and exits 20 — unless `--telegram-live-login` is given, in which case the live QR is sent
//      to the owner's Telegram and a genuine scan is awaited (same flow as the publisher).
//   3. Raw API responses stay in memory; only normalized post metrics are written to disk. No secrets in logs.
//
// Usage:
//   node --env-file-if-exists=.env scripts/wechat-video-analytics.ts [--days 14] [--out-root ~/Movies/e-acc-daily]
//     [--telegram-live-login] [--notify] [--headed] [--no-ai]
//
// Writes under <outRoot>/_analytics/: history.jsonl (one snapshot per run), latest.json, weekly-review-YYYY-MM-DD.md.
// Exit codes: 0 ok · 20 Channels login required (baseline written) · 1 collection or fatal error.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import type { Page, Response } from "@playwright/test";
import { addDays, beijingAt, beijingDate, beijingIso } from "@aihot/contracts/time";
import {
  CHANNELS_HOME_URL,
  EXIT_AUTH_REQUIRED,
  detectAuthOrCaptchaBlock,
  launchPersistentChannelsContext,
  performTelegramLiveQrLogin,
  resolveProfileDir,
  waitForChannelsBoot,
} from "./wechat-video-publish.ts";
import { sendTelegramDirect } from "./wechat-video-notify.ts";
import type { AnalyticsSnapshot, FetchAnalyticsOptions, PostMetrics } from "./publish/types.ts";

const CHANNEL_ID = "wechat-channels";
const STATISTIC_URL = `${CHANNELS_HOME_URL}/statistic/post`;
const POST_LIST_URL = `${CHANNELS_HOME_URL}/post/list`;
const DEFAULT_DAYS = 14;
const DEFAULT_AGY_MODEL = "gemini-helium-medium";
const DEFAULT_HTTP_BASE = "https://api.deepseek.com/v1";
const DEFAULT_HTTP_MODEL = "deepseek-flash";
const NOTIFY_MAX_CHARS = 900;

/** Strict tool-denial sandbox: the model only reads the prompt, never runs commands or reads files (.env). */
const AGY_LOCKDOWN = JSON.stringify({
  toolPermission: "strict",
  allowNonWorkspaceAccess: false,
  permissions: {
    deny: ["read_file(*)", "write_file(*)", "read_url(*)", "execute_url(*)", "command(*)", "mcp(*)"],
  },
});

const expand = (p: string) => path.resolve(p.replace(/^~(?=\/|$)/, homedir()));
const defaultOutRoot = () => path.join(homedir(), "Movies", "e-acc-daily");
const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err));

// ── Value parsing ──

function parseCount(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? Math.round(value) : null;
  if (typeof value !== "string") return null;
  const m = value.replace(/[,，\s]/g, "").match(/^([+-]?\d+(?:\.\d+)?)(万|w|W|亿|k|K)?/);
  if (!m) return null;
  const unit = m[2] ?? "";
  const mult = unit === "亿" ? 1e8 : /万|w/i.test(unit) ? 1e4 : /k/i.test(unit) ? 1e3 : 1;
  return Math.round(Number(m[1]) * mult);
}

/** Completion rate as 0..1 from "45.3%", 45.3 or 0.453. */
function parseRate(value: unknown): number | null {
  let n: number | null = null;
  if (typeof value === "number") n = value;
  else if (typeof value === "string") {
    const m = value.replace(/\s/g, "").match(/^(\d+(?:\.\d+)?)(%)?/);
    if (m) n = m[2] ? Number(m[1]) / 100 : Number(m[1]);
  }
  if (n === null || !Number.isFinite(n) || n < 0 || n > 100) return null;
  if (n > 1) n /= 100;
  return Math.round(n * 10000) / 10000;
}

/** Seconds from 12.3, "12.3秒", "1分2秒", "01:02"; values above 1000 are treated as milliseconds. */
function parseSeconds(value: unknown): number | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return null;
    return Math.round((value > 1000 ? value / 1000 : value) * 10) / 10;
  }
  if (typeof value !== "string") return null;
  const s = value.replace(/\s/g, "");
  const clock = s.match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/);
  if (clock) return Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
  const zh = s.match(/^(?:(\d+)(?:分钟|分))?(?:(\d+(?:\.\d+)?)(?:秒|s))?$/i);
  if (zh && (zh[1] || zh[2])) return Number(zh[1] ?? 0) * 60 + Number(zh[2] ?? 0);
  const plain = s.match(/^(\d+(?:\.\d+)?)/);
  return plain ? parseSeconds(Number(plain[1])) : null;
}

const pad2 = (n: string | number) => String(n).padStart(2, "0");

/** Beijing date/time from "2026-12-08 07:30", "2026年12月8日", "12月08日 07:30" (current Beijing year). */
function parseBeijingDateTime(text: string): { iso: string; date: string } | null {
  let y: string;
  let mo: string;
  let d: string;
  let hh: string | undefined;
  let mm: string | undefined;
  const full = text.match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:\s*(\d{1,2}):(\d{2}))?/);
  if (full) {
    [, y, mo, d, hh, mm] = full as unknown as [string, string, string, string, string?, string?];
  } else {
    const short = text.match(/(\d{1,2})月(\d{1,2})日(?:\s*(\d{1,2}):(\d{2}))?/);
    if (!short) return null;
    y = beijingDate(Date.now()).slice(0, 4);
    [, mo, d, hh, mm] = short as unknown as [string, string, string, string?, string?];
  }
  const date = `${y}-${pad2(mo)}-${pad2(d)}`;
  const at = beijingAt(date, `${pad2(hh ?? 0)}:${pad2(mm ?? 0)}`);
  if (!Number.isFinite(at.getTime())) return null;
  return { iso: beijingIso(at), date };
}

function fromEpoch(value: unknown): { iso: string; date: string } | null {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d{9,13}$/.test(value) ? Number(value) : NaN;
  if (Number.isFinite(n) && n > 1e9) {
    const ms = n < 1e11 ? n * 1000 : n;
    return { iso: beijingIso(ms), date: beijingDate(ms) };
  }
  return typeof value === "string" ? parseBeijingDateTime(value) : null;
}

const normTitle = (s: string) => s.replace(/[\s#，。！？、：；,.!?:;"'“”‘’（）()【】\[\]|·-]+/g, "").toLowerCase();

function emptyPost(title: string, source: PostMetrics["source"]): PostMetrics {
  return {
    id: null,
    title,
    description: null,
    publishedAt: null,
    publishDate: null,
    durationSec: null,
    views: null,
    completionRate: null,
    fastSkipRate: null,
    avgWatchSec: null,
    likes: null,
    shares: null,
    favorites: null,
    comments: null,
    newFollowers: null,
    source,
  };
}

// ── API (XHR/fetch JSON) extraction ──

const ALIASES = {
  id: ["objectid", "exportid", "feedid", "objectnonceid"],
  title: ["title", "shorttitle", "feedtitle"],
  description: ["description", "desc", "content", "feeddesc"],
  createTime: ["createtime", "publishtime", "posttime", "pubtime", "ctime", "create_time"],
  views: ["readcount", "playcount", "viewcount", "vvcount", "totalplaycount", "read_count", "play_count"],
  completionRate: ["fullplayrate", "completerate", "finishrate", "completionrate", "playfinishrate", "full_play_rate"],
  fastSkipRate: ["fastfliprate", "fast_flip_rate", "quickswiperate"],
  avgWatchSec: ["avgplaytime", "avgplaytimesec", "averageplaytime", "avgplayduration", "avgwatchtime", "avg_play_time"],
  likes: ["likecount", "likenum", "praisecount", "like_count"],
  shares: ["forwardcount", "sharecount", "forwardnum", "forward_count", "share_count"],
  favorites: ["favcount", "collectcount", "favoritecount", "fav_count"],
  comments: ["commentcount", "commentnum", "comment_count"],
  newFollowers: ["followcount", "newfollowcount", "follow_count", "fansadd"],
  durationSec: ["videoplaylen", "videoduration", "duration", "playlen"],
} as const;

const METRIC_KEYS = ["views", "completionRate", "avgWatchSec", "likes", "shares", "favorites", "comments"] as const;
const FOLLOWER_TOTAL_KEYS = ["fanscount", "totalfanscount", "followercount", "fansnum", "totalfans", "fans_count"];
const FOLLOWER_DELTA_KEYS = ["newfanscount", "netaddfans", "fansincrease", "addfanscount", "netfansadd", "newfans", "new_fans_count"];

function flatten(obj: Record<string, unknown>, depth = 0, out = new Map<string, unknown>()): Map<string, unknown> {
  const nested: Record<string, unknown>[] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v && typeof v === "object") {
      const child = Array.isArray(v) ? v[0] : v;
      if (child && typeof child === "object" && !Array.isArray(child)) nested.push(child as Record<string, unknown>);
    } else if (!out.has(k.toLowerCase())) {
      out.set(k.toLowerCase(), v);
    }
  }
  if (depth < 3) for (const child of nested) flatten(child, depth + 1, out);
  return out;
}

function pick(flat: Map<string, unknown>, keys: readonly string[]): unknown {
  for (const k of keys) {
    const v = flat.get(k);
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return undefined;
}

function toApiPost(obj: Record<string, unknown>): PostMetrics | null {
  // Counters must sit on the object itself; otherwise a response wrapper would flatten `data.list[0]` into one fake post.
  const own = new Map(Object.entries(obj).filter(([, v]) => v === null || typeof v !== "object").map(([k, v]) => [k.toLowerCase(), v]));
  const hasMetric = METRIC_KEYS.some((k) => {
    const v = pick(own, ALIASES[k]);
    return typeof v === "number" || (typeof v === "string" && /^\d/.test(v));
  });
  if (!hasMetric) return null;
  const flat = flatten(obj);
  const rawId = pick(flat, ALIASES.id);
  const desc = pick(flat, ALIASES.description);
  const rawTitle = pick(flat, ALIASES.title);
  const created = fromEpoch(pick(flat, ALIASES.createTime));
  const description = typeof desc === "string" && desc.trim() ? desc.trim().slice(0, 300) : null;
  const titleText = typeof rawTitle === "string" && rawTitle.trim() ? rawTitle.trim() : description?.split("\n")[0] ?? "";
  if (!titleText && !(rawId && created)) return null;
  const post = emptyPost(titleText.slice(0, 80), "api");
  post.id = typeof rawId === "string" || typeof rawId === "number" ? String(rawId) : null;
  post.description = description;
  post.publishedAt = created?.iso ?? null;
  post.publishDate = created?.date ?? null;
  post.durationSec = parseSeconds(pick(flat, ALIASES.durationSec));
  post.views = parseCount(pick(flat, ALIASES.views));
  post.completionRate = parseRate(pick(flat, ALIASES.completionRate));
  post.fastSkipRate = parseRate(pick(flat, ALIASES.fastSkipRate));
  post.avgWatchSec = parseSeconds(pick(flat, ALIASES.avgWatchSec));
  post.likes = parseCount(pick(flat, ALIASES.likes));
  post.shares = parseCount(pick(flat, ALIASES.shares));
  post.favorites = parseCount(pick(flat, ALIASES.favorites));
  post.comments = parseCount(pick(flat, ALIASES.comments));
  post.newFollowers = parseCount(pick(flat, ALIASES.newFollowers));
  return post;
}

function collectApiPosts(node: unknown, out: PostMetrics[], depth = 0): void {
  if (depth > 10 || !node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) collectApiPosts(item, out, depth + 1);
    return;
  }
  const post = toApiPost(node as Record<string, unknown>);
  if (post) {
    out.push(post);
    return;
  }
  for (const v of Object.values(node)) collectApiPosts(v, out, depth + 1);
}

function findFollowers(node: unknown, acc: { total: number | null; delta: number | null }, depth = 0): void {
  if (depth > 10 || !node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) findFollowers(item, acc, depth + 1);
    return;
  }
  for (const [k, v] of Object.entries(node)) {
    const key = k.toLowerCase();
    if (v && typeof v === "object") findFollowers(v, acc, depth + 1);
    else if (acc.total === null && FOLLOWER_TOTAL_KEYS.includes(key)) acc.total = parseCount(v);
    else if (acc.delta === null && FOLLOWER_DELTA_KEYS.includes(key)) acc.delta = parseCount(v);
  }
}

// ── DOM fallback (inside the <wujie-app> open shadow root) ──

interface DomScrape {
  tables: { headers: string[]; rows: string[][] }[];
  cards: string[];
  text: string;
}

async function scrapeWujie(page: Page): Promise<DomScrape> {
  const host = page.locator("wujie-app").first();
  if (!(await host.count().catch(() => 0))) return { tables: [], cards: [], text: "" };
  return host
    // Runs in the browser; DOM types are not in this script's lib, so the callback stays loosely typed.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .evaluate((el: any) => {
      const root = el.shadowRoot ?? el;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const txt = (node: any): string => String(node?.innerText ?? node?.textContent ?? "").trim();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const all = (scope: any, sel: string): any[] => Array.from(scope.querySelectorAll(sel));
      const tables = all(root, "table").map((t) => ({
        headers: all(t, "thead th, thead td").map(txt),
        rows: all(t, "tbody tr").map((tr) => all(tr, "td").map(txt)),
      }));
      const cards = all(root, '[class*="post-feed-item"], [class*="feed-item"], [class*="post-item"]').slice(0, 80).map(txt);
      const text = Array.from(root.children ?? []).map(txt).join("\n");
      return { tables, cards, text: text.slice(0, 20000) };
    })
    .catch(() => ({ tables: [], cards: [], text: "" }));
}

type DomField = "title" | "time" | "views" | "completionRate" | "avgWatchSec" | "likes" | "shares" | "favorites" | "comments" | "newFollowers";

function headerField(header: string): DomField | null {
  const h = header.replace(/\s/g, "");
  if (/完播率/.test(h)) return "completionRate";
  if (/平均.*(播放|观看)时长|人均.*时长|平均时长/.test(h)) return "avgWatchSec";
  if (/(播放|浏览|观看)(量|数|次数)?$/.test(h) && !/率|时长/.test(h)) return "views";
  if (/点赞|喜欢/.test(h)) return "likes";
  if (/分享|转发/.test(h)) return "shares";
  if (/收藏/.test(h)) return "favorites";
  if (/评论/.test(h)) return "comments";
  if (/关注|涨粉/.test(h)) return "newFollowers";
  if (/(发表|发布)?时间|日期/.test(h)) return "time";
  if (/作品|视频|内容|标题|描述/.test(h)) return "title";
  return null;
}

function firstTitleLine(text: string): string {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const candidates = lines.filter((l) => l.length >= 4 && !parseBeijingDateTime(l) && !/^[\d.,万%:秒\s+-]+$/.test(l));
  return (candidates[0] ?? lines[0] ?? "").slice(0, 80);
}

function postsFromDom(scrape: DomScrape): PostMetrics[] {
  const posts: PostMetrics[] = [];
  for (const table of scrape.tables) {
    const fields = table.headers.map(headerField);
    if (!fields.some((f) => f && f !== "title" && f !== "time")) continue;
    for (const row of table.rows) {
      const post = emptyPost("", "dom");
      row.forEach((cell, i) => {
        const field = fields[i];
        if (field === "title" || (field === null && i === 0)) {
          post.title ||= firstTitleLine(cell);
          if (!post.publishDate) {
            const t = parseBeijingDateTime(cell);
            if (t) [post.publishedAt, post.publishDate] = [t.iso, t.date];
          }
        } else if (field === "time") {
          const t = parseBeijingDateTime(cell);
          if (t) [post.publishedAt, post.publishDate] = [t.iso, t.date];
        } else if (field === "completionRate") post.completionRate = parseRate(cell);
        else if (field === "avgWatchSec") post.avgWatchSec = parseSeconds(cell);
        else if (field) post[field] = parseCount(cell);
      });
      if (post.title) posts.push(post);
    }
  }
  const labeled: [RegExp, "views" | "likes" | "shares" | "favorites" | "comments"][] = [
    [/(?:播放|浏览|观看)[量数]?[：:\s]*([\d.,]+万?)/, "views"],
    [/(?:点赞|喜欢)[：:\s]*([\d.,]+万?)/, "likes"],
    [/(?:分享|转发)[：:\s]*([\d.,]+万?)/, "shares"],
    [/收藏[：:\s]*([\d.,]+万?)/, "favorites"],
    [/评论[：:\s]*([\d.,]+万?)/, "comments"],
  ];
  for (const card of scrape.cards) {
    const title = firstTitleLine(card);
    if (!title) continue;
    const post = emptyPost(title, "dom");
    const t = parseBeijingDateTime(card);
    if (t) [post.publishedAt, post.publishDate] = [t.iso, t.date];
    for (const [re, field] of labeled) {
      const m = card.match(re);
      if (m) post[field] = parseCount(m[1]);
    }
    const rate = card.match(/完播率[：:\s]*([\d.]+%)/);
    if (rate) post.completionRate = parseRate(rate[1]);
    posts.push(post);
  }
  return posts;
}

function followersFromText(text: string, acc: { total: number | null; delta: number | null }): void {
  if (acc.total === null) {
    const m = text.match(/(?:关注者|粉丝)(?:总数|数|总量)?\s*[:：]?\s*\n?\s*([\d.,]+万?)/);
    if (m) acc.total = parseCount(m[1]);
  }
  if (acc.delta === null) {
    const m = text.match(/(?:净增关注|新增关注|新增粉丝|净增粉丝|昨日新增)[^\d+-]{0,8}([+-]?[\d.,]+万?)/);
    if (m) acc.delta = parseCount(m[1]);
  }
}

// ── Merge ──

const NUMERIC_FIELDS = ["durationSec", "views", "completionRate", "fastSkipRate", "avgWatchSec", "likes", "shares", "favorites", "comments", "newFollowers"] as const;

function postKey(p: PostMetrics): string {
  return p.id ?? `${p.publishDate ?? "?"}|${normTitle(p.title).slice(0, 12)}`;
}

/** Same post seen twice; the API title is often the short title while the page shows the description's first line. */
function sameTitle(a: PostMetrics, b: PostMetrics): boolean {
  if (a.publishDate && b.publishDate && a.publishDate !== b.publishDate) return false;
  const hay = (p: PostMetrics) => normTitle(`${p.title}${p.description ?? ""}`);
  const probe = (p: PostMetrics) => normTitle(p.title).slice(0, 10);
  const [pa, pb] = [probe(a), probe(b)];
  return (pa.length >= 4 && hay(b).includes(pa)) || (pb.length >= 4 && hay(a).includes(pb));
}

function mergeInto(target: PostMetrics, from: PostMetrics): void {
  for (const f of NUMERIC_FIELDS) {
    const a = target[f];
    const b = from[f];
    if (b !== null && (a === null || b > a)) target[f] = b;
  }
  target.id ??= from.id;
  target.description ??= from.description;
  target.publishedAt ??= from.publishedAt;
  target.publishDate ??= from.publishDate;
  if (!target.title) target.title = from.title;
  if (target.source !== from.source) target.source = "api+dom";
}

function mergePosts(apiPosts: PostMetrics[], domPosts: PostMetrics[]): PostMetrics[] {
  const byKey = new Map<string, PostMetrics>();
  for (const p of apiPosts) {
    const key = postKey(p);
    const existing = byKey.get(key);
    if (existing) mergeInto(existing, p);
    else byKey.set(key, { ...p });
  }
  const merged = [...byKey.values()];
  for (const d of domPosts) {
    const match = merged.find((p) => sameTitle(p, d));
    if (match) mergeInto(match, d);
    else merged.push({ ...d });
  }
  return merged;
}

// ── Collection ──

function baselineSnapshot(days: number): AnalyticsSnapshot {
  const now = Date.now();
  return {
    channel: CHANNEL_ID,
    capturedAt: beijingIso(now),
    capturedDate: beijingDate(now),
    days,
    authRequired: false,
    authReason: null,
    followers: { total: null, delta: null },
    posts: [],
    sources: { apiResponses: 0, apiPosts: 0, domPosts: 0 },
    errors: [],
  };
}

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle", { timeout: 12_000 }).catch(() => {});
  await page.waitForTimeout(3_000);
  // Gentle scrolls let lazy lists request their next page; still read-only.
  for (let i = 0; i < 3; i++) {
    await page.mouse.wheel(0, 1600).catch(() => {});
    await page.waitForTimeout(1_200);
  }
  await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => {});
}

/** Read-only snapshot of recent post performance from 视频号助手. Never clicks anything. */
export async function collectChannelsAnalytics(opts: FetchAnalyticsOptions = {}): Promise<AnalyticsSnapshot> {
  const days = opts.days ?? DEFAULT_DAYS;
  const snapshot = baselineSnapshot(days);
  const profileDir = resolveProfileDir();
  await mkdir(profileDir, { recursive: true });

  const context = await launchPersistentChannelsContext(profileDir, !opts.headed);
  const jsonBodies: unknown[] = [];
  const pending = new Set<Promise<void>>();
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    const onResponse = (res: Response) => {
      const task = (async () => {
        let host = "";
        try {
          host = new URL(res.url()).host;
        } catch {
          return;
        }
        if (!host.endsWith("channels.weixin.qq.com") || res.request().method() === "OPTIONS") return;
        const type = res.headers()["content-type"] ?? "";
        if (!/json|text\/plain/i.test(type)) return;
        const text = await res.text().catch(() => "");
        if (!text || text.length > 5_000_000 || !/^[\s]*[[{]/.test(text)) return;
        try {
          jsonBodies.push(JSON.parse(text));
        } catch {
          // not JSON after all
        }
      })();
      pending.add(task);
      void task.finally(() => pending.delete(task));
    };
    page.on("response", onResponse);

    await page.goto(CHANNELS_HOME_URL, { waitUntil: "domcontentloaded", timeout: 45_000 });
    let boot = await waitForChannelsBoot(page, 20_000);
    if (boot.state === "auth_block" && opts.telegramLiveLogin) {
      const login = await performTelegramLiveQrLogin({
        page,
        qrPath: path.join(profileDir, "live-login-qr.png"),
        promptCaption: "📊 视频号数据复盘需要登录：请在 2 分钟内用微信扫描此【实时二维码】并确认，mini 浏览器正在等待…",
        successMessage: "✅ 登录态已刷新，正在读取视频号近期数据…",
        timeoutMs: 150_000,
      });
      boot = login.ok ? { state: login.state } : { state: "auth_block", reason: login.reason };
    }
    if (boot.state === "auth_block") {
      snapshot.authRequired = true;
      snapshot.authReason = boot.reason;
      return snapshot;
    }
    if (boot.state === "timeout") snapshot.errors.push("视频号助手首页 20s 内未完成加载，继续尝试读取数据页");

    const followers = { total: null as number | null, delta: null as number | null };
    followersFromText((await scrapeWujie(page)).text, followers);

    const domPosts: PostMetrics[] = [];
    for (const url of [STATISTIC_URL, POST_LIST_URL]) {
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
        await settle(page);
        const block = await detectAuthOrCaptchaBlock(page);
        if (block) {
          snapshot.authRequired = true;
          snapshot.authReason = block;
          break;
        }
        const scrape = await scrapeWujie(page);
        followersFromText(scrape.text, followers);
        domPosts.push(...postsFromDom(scrape));
      } catch (err) {
        snapshot.errors.push(`${new URL(url).pathname}: ${errMsg(err).slice(0, 200)}`);
      }
    }
    page.off("response", onResponse);
    await Promise.allSettled([...pending]);

    const apiPosts: PostMetrics[] = [];
    for (const body of jsonBodies) {
      collectApiPosts(body, apiPosts);
      findFollowers(body, followers);
    }
    const since = addDays(snapshot.capturedDate, -days);
    snapshot.posts = mergePosts(apiPosts, domPosts)
      .filter((p) => !p.publishDate || p.publishDate >= since)
      .sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));
    snapshot.followers = followers;
    snapshot.sources = { apiResponses: jsonBodies.length, apiPosts: apiPosts.length, domPosts: domPosts.length };
    return snapshot;
  } finally {
    await Promise.allSettled([...pending]);
    await context.close().catch(() => {});
  }
}

// ── Local episodes (<outRoot>/YYYY-MM-DD/) ──

export interface EpisodeInfo {
  date: string;
  dir: string;
  durationSec: number | null;
  beatCount: number | null;
  visualStyle: string | null;
  qualityScore: number | null;
  archetype: string | null;
  thesis: string | null;
  /** First caption line — the spoken/written opening hook. */
  hookLine: string | null;
  coverHook: string | null;
  topics: string[];
  shortTitle: string | null;
  publishStatus: string | null;
}

const asRecord = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const asString = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const asNumber = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

async function readJson(file: string): Promise<Record<string, unknown> | null> {
  const raw = await readFile(file, "utf8").catch(() => "");
  if (!raw) return null;
  try {
    return asRecord(JSON.parse(raw));
  } catch {
    return null;
  }
}

async function loadEpisodes(outRoot: string, today: string, days: number): Promise<EpisodeInfo[]> {
  const since = addDays(today, -days);
  const names = await readdir(outRoot).catch(() => [] as string[]);
  const episodes: EpisodeInfo[] = [];
  for (const name of names.filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n) && n >= since && n <= today).sort()) {
    const dir = path.join(outRoot, name);
    const [metrics, renderSpec, spec, status, caption] = await Promise.all([
      readJson(path.join(dir, "metrics.json")),
      readJson(path.join(dir, "render-spec.json")),
      readJson(path.join(dir, "spec.json")),
      readJson(path.join(dir, "publish-status.json")),
      readFile(path.join(dir, "caption.txt"), "utf8").catch(() => ""),
    ]);
    const s = renderSpec ?? spec;
    if (!metrics && !s && !caption) continue;
    const beats = Array.isArray(s?.beats) ? (s.beats as unknown[]) : [];
    const stories = Array.isArray(s?.stories) ? (s.stories as unknown[]) : [];
    const captionLines = caption.split("\n").map((l) => l.trim()).filter(Boolean);
    let topics = stories.map((st) => asString(asRecord(st)?.title)).filter((t): t is string => Boolean(t));
    if (!topics.length) topics = captionLines.filter((l) => /^[-•·]/.test(l)).map((l) => l.replace(/^[-•·]\s*/, ""));
    episodes.push({
      date: name,
      dir,
      durationSec: asNumber(metrics?.durationSec),
      beatCount: asNumber(metrics?.beatCount) ?? (beats.length || null),
      visualStyle: asString(metrics?.visualStyle) ?? asString(s?.visualStyle),
      qualityScore: asNumber(metrics?.qualityScore) ?? asNumber(asRecord(asRecord(s?.meta)?.qualityReport)?.overallScore),
      archetype: asString(s?.archetype),
      thesis: asString(s?.episodeThesis),
      hookLine: captionLines[0] ?? null,
      coverHook: asString(metrics?.coverHookHeadline) ?? asString(asRecord(s?.cover)?.hookHeadline),
      topics: topics.slice(0, 5).map((t) => t.slice(0, 48)),
      shortTitle: asString(status?.shortTitle),
      publishStatus: asString(status?.status),
    });
  }
  return episodes;
}

function matchEpisode(post: PostMetrics, episodes: EpisodeInfo[]): EpisodeInfo | null {
  const text = normTitle(`${post.title}${post.description ?? ""}`);
  const titleHit = (e: EpisodeInfo) =>
    [e.shortTitle, e.hookLine, e.coverHook].some((t) => {
      const probe = t ? normTitle(t).slice(0, 8) : "";
      return probe.length >= 4 && text.includes(probe);
    });
  const hit = episodes.find((e) => e.date === post.publishDate && titleHit(e)) ?? episodes.find(titleHit);
  if (hit) return hit;
  // Date-only match just when neither side has a title to compare (a same-day non-daily post must not borrow the episode).
  const sameDay = episodes.filter((e) => e.date === post.publishDate);
  const untitled = (e: EpisodeInfo) => ![e.shortTitle, e.hookLine, e.coverHook].some(Boolean);
  return sameDay.length === 1 && (!text || untitled(sameDay[0]!)) ? sameDay[0]! : null;
}

// ── Review ──

interface ReviewRow {
  post: PostMetrics;
  episode: EpisodeInfo | null;
}

interface Diagnosis {
  summary: string;
  hook: string[];
  duration: string[];
  cover: string[];
  rules: string[];
}

const avg = (xs: (number | null | undefined)[]) => {
  const v = xs.filter((x): x is number => typeof x === "number");
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};
const fmt = (n: number | null, digits = 0) => (n === null ? "—" : n.toFixed(digits));
const pct = (n: number | null) => (n === null ? "—" : `${(n * 100).toFixed(1)}%`);
const chars = (s: string | null | undefined) => (s ? Array.from(s).length : null);

function rankRows(rows: ReviewRow[]): ReviewRow[] {
  return [...rows].sort(
    (a, b) => (b.post.views ?? -1) - (a.post.views ?? -1) || (b.post.completionRate ?? -1) - (a.post.completionRate ?? -1),
  );
}

const DEFAULT_RULES = [
  "开场钩子 ≤3.5 秒：第一句直接抛出当天最反直觉的数字或结论（带具体数字/公司名），禁止“大家好/今天我们来看”式寒暄。",
  "成片时长控制在 55–70 秒、分镜 ≤9 个：头条讲透 1 条，其余快讯每条 ≤6 秒，结尾 3 秒内抛出评论区问题。",
  "封面主标题 ≤12 字、含 1 个数字或对比词并高亮关键词；封面文字与开场第一句保持同一个钩子，避免标题党落差。",
];

function heuristicDiagnosis(rows: ReviewRow[], followers: AnalyticsSnapshot["followers"]): Diagnosis {
  if (!rows.length) {
    return {
      summary: "本窗口内没有读取到视频号作品数据（可能登录态失效或尚未发布），以下为基线规则，待有数据后再校准。",
      hook: ["暂无播放数据，无法评估开场钩子；继续执行 ≤3.5 秒钩子与数字开场的默认规范。"],
      duration: ["暂无完播数据；保持 55–70 秒、≤9 个分镜的默认节奏。"],
      cover: ["暂无点击数据；封面继续使用 ≤12 字主标题 + 高亮关键词。"],
      rules: [...DEFAULT_RULES],
    };
  }
  const ranked = rankRows(rows);
  const half = Math.max(1, Math.floor(ranked.length / 2));
  const top = ranked.slice(0, half);
  const bottom = ranked.slice(-half);
  const dur = (r: ReviewRow) => r.episode?.durationSec ?? r.post.durationSec;
  const hookLen = (r: ReviewRow) => chars(r.episode?.hookLine ?? r.post.title);
  const coverLen = (r: ReviewRow) => chars(r.episode?.coverHook ?? r.episode?.shortTitle);
  const share = (rs: ReviewRow[], test: (r: ReviewRow) => boolean) => (rs.length ? rs.filter(test).length / rs.length : 0);
  const hasDigit = (r: ReviewRow) => /\d/.test(r.episode?.hookLine ?? r.post.title);
  const isQuestion = (r: ReviewRow) => /[?？]/.test(r.episode?.hookLine ?? r.post.title);

  const topDur = avg(top.map(dur));
  const bottomDur = avg(bottom.map(dur));
  const allCompletion = avg(rows.map((r) => r.post.completionRate));
  const topCompletion = avg(top.map((r) => r.post.completionRate));
  const avgWatch = avg(rows.map((r) => r.post.avgWatchSec));
  const topBeats = avg(top.map((r) => r.episode?.beatCount));
  const topCover = avg(top.map(coverLen));
  const best = ranked[0]!;

  const skip = avg(rows.map((r) => r.post.fastSkipRate));
  const hook = [
    `快速划走率均值 ${pct(skip)}（头部 ${pct(avg(top.map((r) => r.post.fastSkipRate)))} / 尾部 ${pct(avg(bottom.map((r) => r.post.fastSkipRate)))}），这是开场钩子最直接的信号。`,
    `头部作品开场带数字比例 ${pct(share(top, hasDigit))}，尾部 ${pct(share(bottom, hasDigit))}；问句开场比例 头部 ${pct(share(top, isQuestion))} / 尾部 ${pct(share(bottom, isQuestion))}。`,
    `开场句平均长度 头部 ${fmt(avg(top.map(hookLen)))} 字 / 尾部 ${fmt(avg(bottom.map(hookLen)))} 字；最佳作品开场：「${(best.episode?.hookLine ?? best.post.title).slice(0, 40)}」。`,
  ];
  const duration = [
    `平均时长 头部 ${fmt(topDur, 1)}s / 尾部 ${fmt(bottomDur, 1)}s；整体完播率 ${pct(allCompletion)}（头部 ${pct(topCompletion)}），平均观看 ${fmt(avgWatch, 1)}s。`,
  ];
  if (avgWatch !== null && topDur !== null) duration.push(`平均观看约占时长 ${pct(avgWatch / topDur)}，流失点大概率在第 ${fmt(avgWatch, 0)} 秒前后，应把最强信息前置。`);
  const cover = [
    `头部作品封面主标题平均 ${fmt(topCover)} 字；收藏/转发合计 头部 ${fmt(avg(top.map((r) => (r.post.favorites ?? 0) + (r.post.shares ?? 0))))} / 尾部 ${fmt(avg(bottom.map((r) => (r.post.favorites ?? 0) + (r.post.shares ?? 0))))}。`,
  ];

  const targetDur = topDur !== null && bottomDur !== null && topDur + 5 < bottomDur
    ? Math.round(topDur)
    : allCompletion !== null && allCompletion < 0.3
      ? 60
      : Math.round(topDur ?? 65);
  const digitWins = share(top, hasDigit) >= share(bottom, hasDigit);
  const rules = [
    digitWins
      ? "开场钩子 ≤3.5 秒，第一句必须含一个具体数字（价格/参数/排名），延续头部作品的数字开场。"
      : "开场钩子 ≤3.5 秒，改用“反问 + 结论”句式开场（头部作品数字开场并未占优）。",
    `成片目标时长 ≤${targetDur} 秒、分镜 ≤${Math.max(6, Math.round(topBeats ?? 9))} 个；最强的一条信息放在前 ${Math.max(5, Math.round((avgWatch ?? 15) * 0.6))} 秒内讲完。`,
    `封面主标题 ≤${Math.max(8, Math.min(14, Math.round(topCover ?? 12)))} 字，与开场第一句共用同一个钩子并高亮 1 个关键词。`,
  ];
  const followerNote = followers.delta !== null ? `，关注者净增 ${followers.delta}` : "";
  return {
    summary: `近窗口共 ${rows.length} 条作品，最佳「${best.post.title.slice(0, 24)}」播放 ${fmt(best.post.views)}${followerNote}。`,
    hook,
    duration,
    cover,
    rules,
  };
}

// ── LLM diagnosis (agy first, OpenAI-compatible HTTP fallback; no codex) ──

function resolveAgyBin(): string | null {
  const candidates = [process.env.AGY_BIN?.trim() || "", path.join(homedir(), ".local/bin/agy")].filter(Boolean);
  return candidates.find((p) => existsSync(p)) ?? null;
}

interface HttpLlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  extra: Record<string, unknown>;
}

function resolveHttpConfig(): HttpLlmConfig | null {
  const xjjkKey = process.env.XJJK_DEEPSEEK_KEY?.trim();
  const xjjkUrl = process.env.XJJK_DEEPSEEK_URL?.trim();
  if (xjjkKey && xjjkUrl) {
    return { baseUrl: xjjkUrl.replace(/\/+$/, ""), apiKey: xjjkKey, model: "deepseek-v4.1-flash", extra: { thinking: { type: "disabled" } } };
  }
  const llmKey = process.env.LLM_API_KEY?.trim();
  const dsKey = process.env.DEEPSEEK_API_KEY?.trim();
  if (!llmKey && !dsKey) return null;
  const baseUrl = (llmKey ? process.env.LLM_BASE_URL?.trim() : process.env.DEEPSEEK_BASE_URL?.trim()) || DEFAULT_HTTP_BASE;
  const model = (llmKey ? process.env.LLM_MODEL?.trim() : "") || DEFAULT_HTTP_MODEL;
  let extra: Record<string, unknown> = {};
  if (llmKey && process.env.LLM_EXTRA_JSON?.trim()) {
    try {
      extra = asRecord(JSON.parse(process.env.LLM_EXTRA_JSON)) ?? {};
    } catch {
      // ignore malformed extra json
    }
  }
  return { baseUrl: baseUrl.replace(/\/+$/, ""), apiKey: (llmKey || dsKey)!, model, extra };
}

async function runAgyRaw(bin: string, model: string, prompt: string, timeoutMs = 150_000): Promise<string> {
  const work = await mkdtemp(path.join(tmpdir(), "eacc-agy-analytics-"));
  try {
    const args = [
      "--input-format", "stream-json",
      "--output-format", "stream-json",
      "--model", model,
      "--disable-slash-commands",
      "--sandbox",
      "--settings", AGY_LOCKDOWN,
      `--print-timeout=${Math.ceil(timeoutMs / 1000)}s`,
      "-p=",
    ];
    const input = `${JSON.stringify({ event: "user", message: { role: "user", content: prompt } })}\n`;
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn(bin, args, { cwd: work, stdio: ["pipe", "pipe", "pipe"] });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`agy timed out after ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs + 25_000);
      child.stdout.on("data", (d: Buffer) => out.push(d));
      child.stderr.on("data", (d: Buffer) => err.push(d));
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          const msg = Buffer.concat(err).toString("utf8").trim() || Buffer.concat(out).toString("utf8").trim();
          reject(new Error(`agy exited ${code}: ${msg.slice(0, 400)}`));
          return;
        }
        resolve(Buffer.concat(out).toString("utf8"));
      });
      child.stdin.end(input);
    });

    type AgyEvent = {
      event?: string;
      step_update?: { step_type?: string; tool_name?: string };
      result?: { status?: string; response?: string; error?: string; denied_actions?: unknown[] };
    };
    let result: AgyEvent["result"] | null = null;
    const tools = new Set<string>();
    for (const line of stdout.split("\n")) {
      if (!line.startsWith("{")) continue;
      let ev: AgyEvent;
      try {
        ev = JSON.parse(line) as AgyEvent;
      } catch {
        continue;
      }
      if (ev.event === "step_update" && ev.step_update?.step_type === "tool") tools.add(ev.step_update.tool_name ?? "tool");
      else if (ev.event === "result") result = ev.result ?? null;
    }
    if (!result) throw new Error("agy completed without a result event");
    if (result.status !== "SUCCESS") throw new Error(`agy failed: ${String(result.error ?? result.status).slice(0, 400)}`);
    if (tools.size || result.denied_actions?.length) throw new Error(`agy attempted tool use (${[...tools].join(", ")})`);
    if (!result.response?.trim()) throw new Error("agy returned empty response");
    return result.response;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function runHttpRaw(http: HttpLlmConfig, system: string, user: string, timeoutMs = 150_000): Promise<string> {
  const send = (jsonMode: boolean) =>
    fetch(`${http.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${http.apiKey}` },
      body: JSON.stringify({
        ...http.extra,
        model: http.model,
        temperature: 0.3,
        max_tokens: 2000,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    }).then(async (res) => ({ status: res.status, text: await res.text() }));
  let resp = await send(true);
  if (resp.status === 400 && /response_format/i.test(resp.text)) resp = await send(false);
  if (resp.status !== 200) throw new Error(`HTTP LLM ${resp.status}: ${resp.text.slice(0, 300)}`);
  const content = (JSON.parse(resp.text) as { choices?: { message?: { content?: string } }[] }).choices?.[0]?.message?.content;
  if (!content?.trim()) throw new Error("HTTP LLM returned empty message content");
  return content;
}

function extractJsonObject(raw: string): unknown {
  const fenced = raw.trim().match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fenced ? fenced[1]! : raw).trim();
  try {
    return JSON.parse(body);
  } catch {
    const start = body.indexOf("{");
    const end = body.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(body.slice(start, end + 1));
    throw new Error(`model response is not JSON: ${body.slice(0, 160)}`);
  }
}

const REVIEW_SYSTEM = [
  "你是微信视频号短视频运营分析师，负责复盘一档每天约 60–75 秒的「AI 早报」竖屏视频。",
  "只依据用户给出的数据下结论，数据缺失就明确说缺失，不编造数字。",
  "只输出一个 JSON 对象，不要任何其他文字：",
  '{"summary": string, "hook": string[], "duration": string[], "cover": string[], "rules": [string, string, string]}',
  "hook / duration / cover 各 1–3 条具体诊断（引用数据）；rules 必须恰好 3 条下周可执行、可验证的优化规则（含明确数字阈值）。全部用简体中文。",
].join("\n");

function reviewPayload(rows: ReviewRow[], snapshot: AnalyticsSnapshot, heuristic: Diagnosis): string {
  const data = {
    window: { days: snapshot.days, capturedDate: snapshot.capturedDate },
    followers: snapshot.followers,
    posts: rankRows(rows).map((r) => ({
      title: r.post.title,
      publishDate: r.post.publishDate,
      views: r.post.views,
      completionRate: r.post.completionRate,
      fastSkipRate: r.post.fastSkipRate,
      avgWatchSec: r.post.avgWatchSec,
      likes: r.post.likes,
      shares: r.post.shares,
      favorites: r.post.favorites,
      comments: r.post.comments,
      newFollowers: r.post.newFollowers,
      episode: r.episode && {
        durationSec: r.episode.durationSec ?? r.post.durationSec,
        beatCount: r.episode.beatCount,
        visualStyle: r.episode.visualStyle,
        qualityScore: r.episode.qualityScore,
        archetype: r.episode.archetype,
        openingHook: r.episode.hookLine,
        coverHook: r.episode.coverHook,
        topics: r.episode.topics,
      },
    })),
    heuristicBaseline: { hook: heuristic.hook, duration: heuristic.duration, cover: heuristic.cover },
  };
  return `以下是近 ${snapshot.days} 天的作品数据（按播放降序），请输出复盘 JSON：\n${JSON.stringify(data, null, 1)}`;
}

function toDiagnosis(value: unknown, fallback: Diagnosis): Diagnosis {
  const r = asRecord(value);
  if (!r) throw new Error("model JSON is not an object");
  const list = (v: unknown) => (Array.isArray(v) ? v.map(asString).filter((s): s is string => Boolean(s)) : []);
  const rules = list(r.rules);
  if (rules.length < 3) throw new Error(`model returned ${rules.length} rules, need 3`);
  return {
    summary: asString(r.summary) ?? fallback.summary,
    hook: list(r.hook).length ? list(r.hook) : fallback.hook,
    duration: list(r.duration).length ? list(r.duration) : fallback.duration,
    cover: list(r.cover).length ? list(r.cover) : fallback.cover,
    rules: rules.slice(0, 3),
  };
}

async function aiDiagnosis(rows: ReviewRow[], snapshot: AnalyticsSnapshot, heuristic: Diagnosis): Promise<{ diagnosis: Diagnosis; provider: string } | null> {
  const user = reviewPayload(rows, snapshot, heuristic);
  const agy = resolveAgyBin();
  if (agy) {
    try {
      const raw = await runAgyRaw(agy, DEFAULT_AGY_MODEL, `${REVIEW_SYSTEM}\n\n${user}`);
      return { diagnosis: toDiagnosis(extractJsonObject(raw), heuristic), provider: `agy(${DEFAULT_AGY_MODEL})` };
    } catch (err) {
      console.warn(`wechat-video-analytics: agy 诊断失败，尝试 HTTP 回退：${errMsg(err).slice(0, 200)}`);
    }
  }
  const http = resolveHttpConfig();
  if (http) {
    try {
      const raw = await runHttpRaw(http, REVIEW_SYSTEM, user);
      return { diagnosis: toDiagnosis(extractJsonObject(raw), heuristic), provider: `http(${http.model})` };
    } catch (err) {
      console.warn(`wechat-video-analytics: HTTP LLM 诊断失败，改用启发式复盘：${errMsg(err).slice(0, 200)}`);
    }
  }
  return null;
}

// ── Report ──

const cell = (s: string | null | undefined, max = 26) => {
  const v = (s ?? "—").replace(/\|/g, "／").replace(/\s+/g, " ").trim() || "—";
  return Array.from(v).length > max ? `${Array.from(v).slice(0, max).join("")}…` : v;
};

function renderReport(args: {
  reportDate: string;
  snapshot: AnalyticsSnapshot;
  dataSnapshot: AnalyticsSnapshot;
  rows: ReviewRow[];
  episodes: EpisodeInfo[];
  diagnosis: Diagnosis;
  provider: string;
}): string {
  const { reportDate, snapshot, dataSnapshot, rows, episodes, diagnosis, provider } = args;
  const lines: string[] = [];
  lines.push(`# 视频号周复盘 · ${reportDate}`, "");
  lines.push(
    `> 采集：${snapshot.capturedAt} · 窗口 ${snapshot.days} 天 · 数据源 API 响应 ${snapshot.sources.apiResponses} / API 作品 ${snapshot.sources.apiPosts} / 页面作品 ${snapshot.sources.domPosts} · 诊断：${provider}`,
  );
  if (snapshot.authRequired) {
    lines.push(">", `> ⚠️ 视频号登录态失效（${snapshot.authReason ?? "需要扫码"}），本次未能读取最新数据。用 \`--telegram-live-login\` 或在 Telegram 发送 /wx_login（或回复「扫码登录」）后重跑。`);
  }
  if (dataSnapshot !== snapshot) lines.push(">", `> 下方数据沿用上次成功采集（${dataSnapshot.capturedAt}）。`);
  for (const e of snapshot.errors) lines.push(">", `> 采集告警：${e}`);
  lines.push("");

  const posts = rows.map((r) => r.post);
  lines.push("## 概览", "");
  lines.push(`- 关注者：${fmt(dataSnapshot.followers.total)}（净增 ${fmt(dataSnapshot.followers.delta)}）`);
  lines.push(`- 作品数：${posts.length} · 总播放 ${fmt(posts.reduce((a, p) => a + (p.views ?? 0), 0))} · 平均完播率 ${pct(avg(posts.map((p) => p.completionRate)))} · 平均观看 ${fmt(avg(posts.map((p) => p.avgWatchSec)), 1)}s`);
  lines.push(`- 本地成片：${episodes.length} 期，已匹配作品 ${rows.filter((r) => r.episode).length} 条`);
  lines.push(`- 结论：${diagnosis.summary}`, "");

  lines.push("## 表现排行", "");
  if (!rows.length) {
    lines.push("_本窗口暂无作品数据（基线报告）。_", "");
  } else {
    lines.push("| # | 日期 | 标题 | 播放 | 完播率 | 快速划走 | 均播(s) | 点赞 | 转发 | 收藏 | 评论 | 时长(s) | 分镜 | 开场钩子 |");
    lines.push("|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|");
    rankRows(rows).forEach((r, i) => {
      const p = r.post;
      lines.push(
        `| ${i + 1} | ${p.publishDate ?? "—"} | ${cell(p.title)} | ${fmt(p.views)} | ${pct(p.completionRate)} | ${pct(p.fastSkipRate)} | ${fmt(p.avgWatchSec, 1)} | ${fmt(p.likes)} | ${fmt(p.shares)} | ${fmt(p.favorites)} | ${fmt(p.comments)} | ${fmt(r.episode?.durationSec ?? p.durationSec, 1)} | ${fmt(r.episode?.beatCount ?? null)} | ${cell(r.episode?.hookLine, 30)} |`,
      );
    });
    lines.push("");
  }

  lines.push("## 诊断", "", "### 开场钩子", ...diagnosis.hook.map((s) => `- ${s}`), "");
  lines.push("### 时长与节奏", ...diagnosis.duration.map((s) => `- ${s}`), "");
  lines.push("### 封面", ...diagnosis.cover.map((s) => `- ${s}`), "");

  lines.push("## 下周 3 条优化规则", "");
  diagnosis.rules.slice(0, 3).forEach((rule, i) => lines.push(`${i + 1}. ${rule}`));
  lines.push("");

  const unmatched = episodes.filter((e) => !rows.some((r) => r.episode?.date === e.date));
  if (unmatched.length) {
    lines.push("## 未匹配到作品的本地成片", "");
    for (const e of unmatched) {
      lines.push(`- ${e.date}：${cell(e.coverHook ?? e.hookLine, 40)}（时长 ${fmt(e.durationSec, 1)}s · 分镜 ${fmt(e.beatCount)} · 发布状态 ${e.publishStatus ?? "未知"}）`);
    }
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

function notifySummary(reportDate: string, snapshot: AnalyticsSnapshot, rows: ReviewRow[], diagnosis: Diagnosis, reviewPath: string): string {
  const best = rankRows(rows)[0];
  const parts = [
    `📊 视频号周复盘 ${reportDate}`,
    snapshot.authRequired ? `⚠️ 登录态失效：${snapshot.authReason ?? "需扫码"}（发 /wx_login 后重跑）` : "",
    `作品 ${rows.length} 条 · 关注者 ${fmt(snapshot.followers.total)}（净增 ${fmt(snapshot.followers.delta)}）· 平均完播 ${pct(avg(rows.map((r) => r.post.completionRate)))}`,
    best ? `🏆 ${cell(best.post.title, 22)} · 播放 ${fmt(best.post.views)} · 完播 ${pct(best.post.completionRate)}` : "",
    "下周规则：",
    ...diagnosis.rules.slice(0, 3).map((r, i) => `${i + 1}. ${cell(r, 150)}`),
    `📄 ${path.basename(reviewPath)}`,
  ].filter(Boolean);
  const text = parts.join("\n");
  return Array.from(text).length > NOTIFY_MAX_CHARS ? `${Array.from(text).slice(0, NOTIFY_MAX_CHARS - 1).join("")}…` : text;
}

async function lastGoodSnapshot(historyPath: string): Promise<AnalyticsSnapshot | null> {
  const raw = await readFile(historyPath, "utf8").catch(() => "");
  const lines = raw.split("\n").filter((l) => l.trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const snap = JSON.parse(lines[i]!) as AnalyticsSnapshot;
      if (!snap.authRequired && Array.isArray(snap.posts) && snap.posts.length) return snap;
    } catch {
      // skip corrupt line
    }
  }
  return null;
}

export interface WeeklyReviewOptions extends FetchAnalyticsOptions {
  /** Push a ≤900-char summary to Telegram. */
  notify?: boolean;
  /** Use agy / HTTP LLM for the diagnosis (default true); false writes the deterministic heuristic review. */
  ai?: boolean;
}

export interface WeeklyReviewResult {
  /** 0 ok · 20 login required · 1 collection error. */
  exitCode: number;
  snapshot: AnalyticsSnapshot;
  reviewPath: string;
  latestPath: string;
  historyPath: string;
  diagnosisProvider: string;
  notified: boolean;
}

/** Collects a snapshot, appends history, writes latest.json and the weekly review markdown, optionally notifies. */
export async function runWeeklyReview(opts: WeeklyReviewOptions = {}): Promise<WeeklyReviewResult> {
  const days = opts.days ?? DEFAULT_DAYS;
  const outRoot = expand(opts.outRoot ?? defaultOutRoot());
  const analyticsDir = path.join(outRoot, "_analytics");
  await mkdir(analyticsDir, { recursive: true });
  const historyPath = path.join(analyticsDir, "history.jsonl");
  const latestPath = path.join(analyticsDir, "latest.json");

  let exitCode = 0;
  let snapshot: AnalyticsSnapshot;
  try {
    snapshot = await collectChannelsAnalytics({ ...opts, days, outRoot });
    if (snapshot.authRequired) exitCode = EXIT_AUTH_REQUIRED;
  } catch (err) {
    snapshot = baselineSnapshot(days);
    snapshot.errors.push(`采集失败：${errMsg(err).slice(0, 300)}`);
    exitCode = 1;
  }

  await appendFile(historyPath, `${JSON.stringify(snapshot)}\n`, "utf8");
  await writeFile(latestPath, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");

  const dataSnapshot = snapshot.posts.length ? snapshot : ((await lastGoodSnapshot(historyPath)) ?? snapshot);
  const reportDate = beijingDate(Date.now());
  const episodes = await loadEpisodes(outRoot, reportDate, days);
  const since = addDays(reportDate, -days);
  const rows: ReviewRow[] = dataSnapshot.posts
    .filter((p) => !p.publishDate || p.publishDate >= since)
    .map((post) => ({ post, episode: matchEpisode(post, episodes) }));

  const heuristic = heuristicDiagnosis(rows, dataSnapshot.followers);
  let diagnosis = heuristic;
  let provider = rows.length ? "heuristic" : "heuristic(baseline)";
  if (opts.ai !== false && rows.length) {
    const ai = await aiDiagnosis(rows, dataSnapshot, heuristic);
    if (ai) [diagnosis, provider] = [ai.diagnosis, ai.provider];
  }

  const reviewPath = path.join(analyticsDir, `weekly-review-${reportDate}.md`);
  await writeFile(reviewPath, renderReport({ reportDate, snapshot, dataSnapshot, rows, episodes, diagnosis, provider }), "utf8");

  let notified = false;
  if (opts.notify) {
    const sent = await sendTelegramDirect({ text: notifySummary(reportDate, snapshot, rows, diagnosis, reviewPath) });
    notified = Boolean(sent?.ok);
    if (!notified) console.warn(`wechat-video-analytics: Telegram 推送未成功（${sent?.detail ?? "未配置 TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID"}）`);
  }
  return { exitCode, snapshot, reviewPath, latestPath, historyPath, diagnosisProvider: provider, notified };
}

// ── CLI ──

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const arg = (name: string) => {
    const at = argv.indexOf(name);
    return at >= 0 ? argv[at + 1] : undefined;
  };
  const has = (name: string) => argv.includes(name);
  if (has("--help") || has("-h")) {
    console.log(
      "Usage: scripts/wechat-video-analytics.ts [--days 14] [--out-root ~/Movies/e-acc-daily] [--telegram-live-login] [--notify] [--headed] [--no-ai]",
    );
    return;
  }
  const daysRaw = arg("--days");
  const days = daysRaw ? Number(daysRaw) : DEFAULT_DAYS;
  if (!Number.isInteger(days) || days < 1 || days > 90) throw new Error(`--days 需为 1–90 的整数（收到 ${daysRaw}）`);

  const result = await runWeeklyReview({
    days,
    outRoot: arg("--out-root"),
    telegramLiveLogin: has("--telegram-live-login"),
    notify: has("--notify"),
    headed: has("--headed"),
    ai: !has("--no-ai"),
  });
  const s = result.snapshot;
  console.log(
    `wechat-video-analytics: ${s.authRequired ? `登录态失效（${s.authReason}）` : `作品 ${s.posts.length} 条`} · API 响应 ${s.sources.apiResponses} · 诊断 ${result.diagnosisProvider}`,
  );
  console.log(`  review:  ${result.reviewPath}`);
  console.log(`  latest:  ${result.latestPath}`);
  console.log(`  history: ${result.historyPath}`);
  for (const e of s.errors) console.warn(`  warn: ${e}`);
  process.exitCode = result.exitCode;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(`wechat-video-analytics: ${errMsg(err)}`);
    process.exit(1);
  });
}
