import { UNSAFE_decodeViaTurboStream } from "react-router";
// Run after `npm run build -w @aihot/web`. Real production server/router, synthetic HTTP API only.
import assert from "node:assert/strict";
import { ADMIN } from "@aihot/site";
import { SIGN_IN_HOME } from "@aihot/contracts/admin";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { readdir, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ChronicleResponse } from "@aihot/contracts/chronicle";
import { CATEGORY_KEYS } from "@aihot/contracts/taxonomy";
import { parseHTML } from "linkedom";
import type { LbBoardResponse } from "@aihot/leaderboard/contracts";
import { chronicle } from "./chrono-fixture.ts";
import { fakeApi, startWebServer } from "./web-server.ts";
import { chromium } from "@playwright/test";
import { dailyArtBanner, dailyArtForDate, dailyArtSrcSet } from "@aihot/site/daily-art";
import { dailyArtClock } from "../app/features/art/daily-art.ts";

const seoSource = { id: "src", name: "示例媒体", kind: "rss", firstParty: false, iconUrl: null };
const seoItem = {
  id: "seo-sample", revision: 1, title: "示例标题", originalTitle: null, summary: "示例摘要", reason: null, source: seoSource,
  links: { aihot: "/items/seo-sample", original: "https://example.com/report" }, publishedAt: "2026-10-09T01:00:00.000Z",
  discoveredAt: "2026-10-09T01:05:00.000Z", timelineAt: "2026-10-09T01:05:00.000Z", category: null, tags: ["开源"], score: null,
  selected: true, channel: "news", story: null, x: null, readingMode: "summary-only", author: null, language: "zh", body: null,
  outline: [], relatedStories: [], topics: [], tagTopics: {}, daily: null, mentions: [], sameEvent: null, indexable: true, googleNoindex: false, markdownAvailable: false, group: null, hasTranslation: false, bodyLanguage: "zh",
};
const seoStory = {
  publicId: "seo-story", title: "示例事件", status: "active", reportCount: 2, sourceCount: 2, firstReportAt: "2026-10-08T00:00:00.000Z",
  latestAt: "2026-10-09T00:00:00.000Z", digest: "事件综述", digestUpdatedAt: null, summary: null, excerpt: null, latest: null,
  whyHot: { participants48h: 0, newParticipants6h: 0, recentReports24h: 0, observationComplete: true, rank: null, heat: null },
  developments: [], officialReports: [], timeline: [], roundups: [], heat: [], related: [], topics: [], latestReport: null, mentions: [],
};

/** The JSON-LD entries of a rendered page. */
function jsonLd(html: string): Array<Record<string, unknown>> {
  return [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].flatMap((m) => [JSON.parse(m[1]!)].flat());
}

function alternate(document: ReturnType<typeof parseHTML>["document"], language: string) {
  return [...document.querySelectorAll('link[rel="alternate"]')].find((link) => (link.getAttribute("hrefLang") ?? link.getAttribute("hreflang")) === language);
}

/** The shared deadline and capped browser lifetime of a successful page or Router response. */
function sharedCache(response: Response, maxSeconds: number) {
  const cc = response.headers.get("Cache-Control") ?? "";
  const match = /^public, max-age=(\d+), s-maxage=(\d+), must-revalidate$/.exec(cc);
  assert.ok(match, cc);
  const seconds = Number(match[2]);
  assert.ok(seconds > 0 && seconds <= maxSeconds, cc);
  assert.equal(Number(match[1]), Math.min(seconds, 300));
  const expires = response.headers.get("X-Accel-Expires") ?? "";
  assert.match(expires, /^@\d+$/);
  const date = Date.parse(response.headers.get("Date")!) / 1000;
  assert.ok(Number(expires.slice(1)) >= date + seconds && Number(expires.slice(1)) <= date + maxSeconds, expires);
  assert.doesNotMatch(response.headers.get("Vary") ?? "", /(?:^|,)\s*(?:Cookie|Accept-Language)\s*(?:,|$)/i);
  assert.equal(response.headers.get("Set-Cookie"), null);
}

/** Absolute links the web process renders for crawlers (SITE_URL, as the server reads it). */
const site = (process.env.SITE_URL || "https://e-acc.ai").replace(/\/+$/, "");
const mediaPath = "/media/art/epochs/sapiens-language-800.webp";
const mediaCacheControl = "public, max-age=86400, s-maxage=604800, stale-while-revalidate=2592000";
/** The API's English edition of the fixture: its reader-facing text in English, as the real API serves it. */
const englishChronicle: ChronicleResponse = {
  eras: chronicle.eras.map((e) => ({ ...e, title: `Era ${e.id}`, summary: "An era", artStyle: "Engraving", ...(e.epoch ? { epoch: `Epoch ${e.id}` } : {}) })),
  milestones: chronicle.milestones.map((m) => ({ ...m, title: `Moment ${m.id}`, detail: "A moment" })),
  metrics: chronicle.metrics,
};
let web: ChildProcess;
let origin: string;
let logs = "";
let deadline: number;
let refreshAt: string;
let metaDelayMs = 0;
const apiCookies: Array<string | undefined> = [];
const apiRequests: string[] = [];
function apiResponse(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url!, "http://api.local");
  apiCookies.push(req.headers.cookie);
  apiRequests.push(url.pathname + url.search);
  res.setHeader("Content-Type", "application/json");
  if (url.pathname === "/api/site/meta") {
    const respond = () => res.end(JSON.stringify({ changelogVersion: "2026-09-28T12:00" }));
    return metaDelayMs ? setTimeout(respond, metaDelayMs) : respond();
  }
  if (url.pathname === "/api/site/timeline") {
    const filters = { channel: "all", category: url.searchParams.get("category"), tag: null, topic: null };
    res.setHeader("X-Accel-Expires", `@${deadline}`);
    res.setHeader("Cache-Control", "public, max-age=30, s-maxage=30");
    return res.end(JSON.stringify({ filters, cards: [], nextCursor: null, refreshAt, dayCounts: [], generatedAt: "2026-09-28T00:00:00Z" }));
  }
  if (url.pathname === "/api/site/indices/cost-of-intelligence") return res.end(JSON.stringify({ tiers: [{ reference: "GPT-4", ratio: 714.9, halvingMonths: 3.8, points: [{ date: "2023-03-14" }, { date: "2026-10-01" }] }] }));
  if (url.pathname === "/api/site/chronicle") return res.end(JSON.stringify(url.searchParams.get("lang") === "en" ? englishChronicle : chronicle));
  if (url.pathname === "/api/site/chronicle/bounds") return res.end(JSON.stringify({ earliest: "2026-09-01", feed: "2026-09-01", hot: "2026-09-01", daily: "2026-09-01", today: "2026-10-09", kardashev: null }));
  if (url.pathname === "/api/site/leaderboard/boards/overall") {
    const board: LbBoardResponse = {
      run: { id: "cache-run", methodologyVersion: "v16", generatedAt: "2026-10-09T00:00:00Z", fx: null },
      board: { key: "overall", name: "Overall", title: "Model leaderboard", description: "Public evaluations", howToRead: "Shared evidence", sourceCount: 3, operatorCount: 3, modelCount: 3 },
      tabs: [], entries: [1, 2, 3].map((rank) => ({ rank, score: 90 - rank, sourceCount: 3, coverage: 1, confidence: "HIGH", stability: null, price: null,
        model: { slug: `model-${rank}`, name: `Model ${rank}`, provider: "Fixture", releasedAt: "2026-09-01", brand: { src: null, monogram: "M", raster: false } },
      })),
    };
    return res.end(JSON.stringify(board));
  }
  if (url.pathname === "/api/site/hot") return res.end(JSON.stringify({ computedAt: "2026-10-09T00:00:00Z", windowHours: 48, entries: [] }));
  if (url.pathname === "/api/site/changelog") {
    const english=url.searchParams.get("lang")==="en";
    return res.end(JSON.stringify({latestVersion:"2026-10-01T08:00",releases:[{date:"2026-10-01",time:"08:00",kind:"公告",title:english?"Website launch":"网站上线",body:[english?"A **daily briefing** every morning.":"每天早上出一份**日报**。"]}]}));
  }
  if (url.pathname === "/api/site/cache-example") { res.setHeader("Cache-Control", "public, max-age=30, s-maxage=60"); return res.end("{}"); }
  if (url.pathname === "/feed/picks.xml") { res.setHeader("Content-Type", "application/rss+xml"); res.setHeader("Cache-Control", "public, max-age=60"); return res.end("<rss/>"); }
  if (url.pathname === "/api/site/download") {
    res.setHeader("Content-Type", "text/markdown; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="article.md"');
    return res.end("# Article");
  }
  if (url.pathname === "/api/site/echo-client") return res.end(JSON.stringify({ forwarded: req.headers["x-forwarded-for"], real: req.headers["x-real-ip"] }));
  if (/^\/api\/site\/items\/(native-en|legacy-zh|bilingual|actual-en|foreign-body|unknown-body)(?:\/original)?$/.test(url.pathname)) {
    const id = url.pathname.split("/")[4]!;
    const zh = url.searchParams.get("lang") === "zh";
    const bilingual = id === "bilingual";
    const legacy = id === "legacy-zh";
    const actual = legacy ? "zh" : bilingual && zh ? "zh" : "en";
    return res.end(JSON.stringify({ ...seoItem, id, title: actual === "zh" ? "中文标题" : "Native English headline", summary: actual === "zh" ? "中文摘要" : "English summary", editorialLanguage: legacy || id === "actual-en" ? "zh" : "en", language: "en",
      readingMode: "full", body: { original: id === "foreign-body" ? "<p>Texte original français autorisé.</p>" : "<p>Permitted original English body.</p>", zh: null, zhKind: null, complete: true }, bodyLanguage: "original",
      contentLanguage: { requested: zh ? "zh" : "en", status: bilingual && zh ? "translated" : "original", sourceLanguage: legacy || id === "actual-en" ? "zh" : "en", language: actual },
      bodyContentLanguage: { requested: zh ? "zh" : "en", status: id === "foreign-body" || id === "unknown-body" ? "original" : "original-english", sourceLanguage: id === "foreign-body" ? "fr" : "en", language: id === "foreign-body" ? "fr" : id === "unknown-body" ? "unknown" : "en" },
    }));
  }
  if (url.pathname === "/api/site/pool") return res.end(JSON.stringify({ filters: { channel: "all", category: null, tag: null, q: url.searchParams.get("q"), tab: "latest" }, items: [], page: 1, pageCount: 1, total: 0, freshness: "2026-09-28T00:00:00Z", todayCount: 0 }));
  if (url.pathname === "/api/site/topics") return res.end(JSON.stringify({ groups: [{ key: "field", name: "Fields", blurb: "By field" }], topics: [{ slug: "robots", name: "Robots", definition: "Robotics news", group: "field", brand: null, total: 40, recent: 0, indexable: true, latest: null }] }));
  if (url.pathname === "/api/site/topics/robots") return res.end(JSON.stringify({ topic: { slug: "robots", name: "Robots", definition: "Robotics news", group: "field", groupName: "Fields", brand: null, total: 40, recent: 0, poolTotal: 40, latest: null, indexable: true }, modules: {}, items: [], page: Number(url.searchParams.get("page") ?? 1), pageCount: 2, pageSize: 20 }));
  if (url.pathname === "/api/site/reports/daily") return res.end(JSON.stringify({ items: [{ key: "2026-09-01", title: "English briefing" }] }));
  const report = /^\/api\/site\/reports\/(daily|weekly|monthly)\/(latest-page|navigation\/[^/]+|[^/]+)$/.exec(url.pathname);
  if (report) {
    const kind = report[1]!;
    const key = kind === "daily" ? "2026-09-01" : kind === "weekly" ? "2026-W39" : "2026-09";
    const zh = url.searchParams.get("lang") === "zh";
    const entry = { key, title: zh ? "中文报告" : "English briefing" };
    const detail = { ...entry, kind, reportTimeZone: "America/New_York", windowStart: "2026-09-01T00:00:00Z", windowEnd: "2026-09-02T00:00:00Z", generatedAt: "2026-09-02T00:00:00Z", revision: 1, lead: null, overview: null, highlights: [], sections: [], stories: [], flashes: [], cover: null, metrics: {}, readingMinutes: 1, prev: null, next: null, mentions: [],
      editorialLanguage: "en", contentLanguage: { status: zh ? "translated" : "original", sourceLanguage: "en" } };
    return res.end(JSON.stringify(report[2] === "latest-page" ? { report: detail, index: [entry] } : report[2]!.startsWith("navigation/") ? { items: [entry] } : detail));
  }
  if (url.pathname === "/api/site/items/long-lived") return res.end(JSON.stringify({ id: "long-lived", title: "t" }));
  if (url.pathname === "/api/site/items/seo-sample") return res.end(JSON.stringify(seoItem));
  if (url.pathname === "/api/site/stories/mixed-story") return res.end(JSON.stringify({ ...seoStory, publicId:"mixed-story",title:"An English digest title",digest:"A new English digest.",summary:"历史中文摘要",editorialLanguage:"en",
    contentLanguage:{requested:url.searchParams.get("lang"),status:"original",sourceLanguage:"unknown",language:"unknown"},
    developments:[1,2].map(index=>({factId:`legacy-fact-${index}`,title:`历史事实 ${index}`,firstReportAt:seoStory.firstReportAt,occurredAt:null,reportCount:1,representative:{id:`legacy-${index}`,title:"A current English article",summary:"A verified English summary.",source:seoSource,publishedAt:seoStory.firstReportAt,originalUrl:"https://example.com/report",selected:true}})),
  }));
  if (url.pathname === "/api/site/stories/seo-story") return res.end(JSON.stringify(seoStory));
  if (url.pathname === "/api/site/contact") return res.end(JSON.stringify({ wechatQr: "/qr.png", feishuQr: "/qr.png" }));
  if (url.pathname === "/api/site/stories/merged") {
    res.statusCode = 308;
    return res.end(JSON.stringify({ mergedInto: "surviving-story" }));
  }
  if (url.pathname === "/api/site/stories/retired") {
    res.statusCode = 410;
    return res.end(JSON.stringify({ code: "gone" }));
  }
  res.statusCode = url.pathname.startsWith("/api/admin/") ? 401 : 404;
  res.end(JSON.stringify({ code: "not_found" }));
}
const api = createServer(apiResponse);

beforeEach(() => {
  deadline = Math.floor(Date.now() / 1000) + 20;
  refreshAt = new Date((deadline + 5) * 1000).toISOString();
});

before(async () => {
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  web = spawn(process.execPath, [fileURLToPath(new URL("../server.ts", import.meta.url))], {
    env: { ...process.env, WEB_PORT: "0", TRUST_PROXY: "false", API_BASE_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}` },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`web did not start: ${logs}`)), 15_000);
    web.on("exit", () => { clearTimeout(timeout); reject(new Error(`web exited: ${logs}`)); });
    web.stderr!.on("data", (chunk) => { logs += String(chunk); });
    web.stdout!.on("data", (chunk) => {
      logs += String(chunk);
      const match = logs.match(/"msg":"web started","port":(\d+)/);
      if (match) {
        origin = `http://127.0.0.1:${match[1]}`;
        clearTimeout(timeout);
        resolve();
      }
    });
  });
});

after(async () => {
  if (web && web.exitCode === null) {
    web.kill("SIGTERM");
    await once(web, "exit");
  }
  api.closeAllConnections();
  await new Promise<void>((resolve) => api.close(() => resolve()));
});

// Server rendering must stay anonymous so HTML and Router data can share each route's cache entry.
test("shared public HTML and Router data are byte-identical across cookies, languages and bot user agents", async () => {
  const now = Date.parse("2026-10-09T12:00:00Z");
  deadline = now / 1000 + 20;
  refreshAt = new Date((deadline + 5) * 1000).toISOString();
  const clock = `import { mock } from "node:test"; mock.timers.enable({ apis: ["Date"], now: ${now} });`;
  const fixture = await startWebServer(createServer(apiResponse), {
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=data:text/javascript,${encodeURIComponent(clock)}`,
  });
  const preferences: Record<string, string>[] = [
    {},
    { Cookie: "eacc_language=zh; session=x" },
    { "Accept-Language": "zh-CN,zh;q=0.9" },
    { "User-Agent": "Googlebot" },
  ];
  try {
    for (const [path, seconds] of [
      ["/", 20], ["/hot", 120], ["/all", 180], ["/all?q=robot", 180], ["/daily", 600], ["/daily/2026-09-01", 3600],
      ["/zh/hot", 120], ["/chronicle", 3600], ["/leaderboard", 600], ["/items/seo-sample", 600], ["/story/seo-story", 300],
      ["/topics/robots", 180], ["/starred", 300], ["/zh/starred", 300], ["/feedback", 300], ["/zh/feedback", 300],
      ["/feedback?from=%2Fitems%2Fseo-sample", 300], ["/subscribe", 300], ["/zh/subscribe", 300], ["/subscribe?token=cache-contract", 300],
    ] as const) {
      for (const data of [false, true]) {
        const url = new URL(path, fixture.origin);
        if (data) url.pathname = url.pathname === "/" ? "/_.data" : `${url.pathname}.data`;
        const bodies = await Promise.all(preferences.map(async (headers) => {
          const response = await fetch(url, { headers });
          assert.equal(response.status, 200, url.pathname);
          sharedCache(response, seconds);
          assert.equal(response.headers.get("Cache-Control"), `public, max-age=${Math.min(seconds, 300)}, s-maxage=${seconds}, must-revalidate`);
          assert.equal(response.headers.get("X-Accel-Expires"), `@${now / 1000 + seconds}`);
          return Buffer.from(await response.arrayBuffer());
        }));
        for (let index = 1; index < bodies.length; index++) assert.deepEqual(bodies[index], bodies[0], `${url.pathname}${url.search}, ${JSON.stringify(preferences[index])}`);
      }
    }
  } finally {
    await fixture.stop();
  }
});

test("cookies, private policies and missing policies keep successful pages uncached", async () => {
  const preload = `
    const build = await import(${JSON.stringify(new URL("../build/server/index.js", import.meta.url).href)});
    const route = build.routes["routes/hot"];
    const loader = route.module.loader;
    route.module = { ...route.module, loader: async (args) => {
      const result = await loader(args);
      const policy = new URL(args.request.url).searchParams.get("policy");
      const headers = new Headers(result.init.headers);
      headers.set("Expires", "Fri, 09 Oct 2026 12:00:00 GMT");
      if (policy === "cookie") headers.set("Set-Cookie", "cache_test=x; Path=/; HttpOnly");
      if (policy === "private") headers.set("Cache-Control", "private, s-maxage=120");
      if (policy === "no-store") headers.set("Cache-Control", "public, no-store, s-maxage=120");
      if (policy === "missing") headers.delete("Cache-Control");
      result.init.headers = headers;
      return result;
    } };
  `;
  const fixture = await startWebServer(createServer(apiResponse), {
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=data:text/javascript,${encodeURIComponent(preload)}`,
  });
  try {
    for (const policy of ["cookie", "private", "no-store", "missing"]) {
      for (const suffix of ["", ".data"]) {
        for (const method of ["GET", "HEAD"]) {
          const response = await fetch(`${fixture.origin}/hot${suffix}?policy=${policy}`, { method });
          assert.equal(response.status, 200, `${method} ${suffix} ${policy}`);
          assert.equal(response.headers.get("Cache-Control"), "private, no-store");
          assert.equal(response.headers.get("X-Accel-Expires"), "0");
          assert.equal(response.headers.get("Expires"), null);
          assert.equal(response.headers.get("Set-Cookie"), policy === "cookie" ? "cache_test=x; Path=/; HttpOnly" : null);
          await response.text();
        }
      }
    }
    for (const path of ["/products", "/search-busy?q=robot", "/all/search-busy?q=robot"]) {
      for (const data of [false, true]) {
        const url = new URL(path, fixture.origin);
        if (data) url.pathname += ".data";
        const response = await fetch(url);
        assert.equal(response.status, 200, url.pathname);
        assert.equal(response.headers.get("Cache-Control"), "private, no-store");
        assert.equal(response.headers.get("X-Accel-Expires"), "0");
        await response.text();
      }
    }
  } finally {
    await fixture.stop();
  }
});

test("public route subsets produce the same complete navigation data; filters still differ", async () => {
  const answers = await Promise.all(["", "?_routes=root", "?_routes=routes%2Fhome", "?_routes=unknown"].map(async (query) => {
    const res = await fetch(`${origin}/_.data${query}`);
    assert.equal(res.status, 200);
    sharedCache(res, 20);
    assert.equal(res.headers.get("X-Accel-Expires"), `@${deadline}`);
    const body = await res.text();
    assert.ok(body.includes("root") && body.includes("routes/home"));
    return body;
  }));
  assert.ok(answers.every((body) => body === answers[0]));
  const category = CATEGORY_KEYS.at(-1)!;
  const filtered = await fetch(`${origin}/_.data?category=${category}&_routes=root`);
  const body = await filtered.text();
  assert.ok(body.includes(category));
  assert.notEqual(body, answers[0]);
});

test("URL editions isolate HTML and Router data while preferences cannot change a URL", async () => {
  const english = await fetch(`${origin}/`, { headers: { "Accept-Language": "en-US" } });
  const englishHtml = await english.text();
  assert.equal(english.status, 200);
  assert.match(englishHtml, /<html lang="en"/);
  assert.match(englishHtml, /This time,/);
  assert.match(englishHtml, /<a[^>]*href="\/chronicle"[^>]*>Explore the Acceleration →<\/a>/);
  assert.match(englishHtml.replaceAll("<!-- -->", ""), /GPT-4-level intelligence: <\/span><b>715× cheaper<\/b> since <span[^>]*>March <\/span>2023, halving every 3\.8 months/);
  assert.doesNotMatch(englishHtml, /English editions appear when available/);
  const chinese = await fetch(`${origin}/zh`, { headers: { "Accept-Language": "zh-TW,en;q=0.8" } });
  const chineseHtml = await chinese.text();
  assert.match(chineseHtml, /<html lang="zh-CN"/);
  assert.match(chineseHtml.replaceAll("<!-- -->", ""), /GPT-4 级智能自 2023 年<b>便宜了 715 倍<\/b>，每 3\.8 个月减半/);
  // The front page's h1 is what readers search for; the line under it is display copy.
  assert.match(chineseHtml, /<h1 class="deck-heading">今日 AI 新闻：精选与新兴事件<\/h1>/);
  assert.match(chineseHtml, /<p class="[^"]*">这一次，/);
  assert.match(englishHtml, /<h1 class="deck-heading">Today’s AI news: editorial picks and emerging stories<\/h1>/);
  assert.match(chineseHtml, /"@type":"WebSite"/);
  // The acceleration (/chronicle) is the signature view: second in the top bar and a tab on phones.
  assert.match(chineseHtml, /aria-label="底部导航"[\s\S]*?href="\/zh\/chronicle"[^>]*>[\s\S]*?<span>加速史<\/span>/);
  // The figure is today's, so a past day of the time machine goes without it.
  assert.doesNotMatch((await (await fetch(`${origin}/zh?at=2026-09-01`)).text()).replaceAll("<!-- -->", ""), /便宜了 715 倍/);
  assert.notEqual(chineseHtml, englishHtml);
  const manual = await fetch(`${origin}/`, { headers: { "Accept-Language": "zh-CN", Cookie: "eacc_language=zh; admin_session=private" } });
  assert.match(await manual.text(), /<html lang="en"/);
  for (const res of [english, chinese, manual]) sharedCache(res, 20);
  const started = Date.now();
  const plain = await fetch(`${origin}/about.data`);
  const signedIn = await fetch(`${origin}/about.data?_routes=root`, { headers: { cookie: "admin_session=private; aihot_vid=reader" } });
  sharedCache(plain, 300);
  sharedCache(signedIn, 300);
  const decoded = await Promise.all([plain, signedIn].map(async (response) => {
    const { value } = await UNSAFE_decodeViaTurboStream(response.body!, globalThis);
    const result = value as { root: { data: { locale: string } }; "routes/about": { data: { expiresAt: number } } };
    assert.equal(result.root.data.locale, "en");
    const { expiresAt, ...content } = result["routes/about"].data;
    // Each read owns its server deadline; crossing a second must not change business content.
    assert.ok(expiresAt >= started + 299_000 && expiresAt <= Date.now() + 300_000);
    return { ...result, "routes/about": { data: content } };
  }));
  assert.deepEqual(decoded[1], decoded[0]);
  const localized = await fetch(`${origin}/about.data`, { headers: { cookie: "eacc_language=zh" } });
  assert.match(await localized.text(), /"locale".*"en"/);
  const chineseData = await fetch(`${origin}/zh/about.data`, { headers: { cookie: "eacc_language=en" } });
  assert.match(await chineseData.text(), /"locale".*"zh"/);
  assert.ok(apiCookies.every((cookie) => !cookie));
});

test("changelog renders English prose, kind filters and calendar labels; Chinese remains available",async()=>{
  const en=await fetch(`${origin}/changelog`,{headers:{"Accept-Language":"en"}});
  assert.equal(en.status,200);sharedCache(en,300);
  const english=parseHTML(await en.text()).document.querySelector("main")!;
  assert.match(english.textContent!,/Website launch/);assert.match(english.textContent!,/Announcement/);
  assert.match(english.textContent!,/Oct 1, 2026/);assert.match(english.textContent!,/Thursday/);assert.match(english.textContent!,/October 2026/);
  assert.doesNotMatch(english.textContent!,/[\u3400-\u9fff]/u);
  assert.equal(english.querySelector("article b")?.textContent,"daily briefing");
  const zh=await fetch(`${origin}/zh/changelog`,{headers:{"Accept-Language":"en",cookie:"eacc_language=zh"}});
  const chinese=parseHTML(await zh.text()).document.querySelector("main")!;
  assert.match(chinese.textContent!,/网站上线/);assert.match(chinese.textContent!,/公告/);assert.match(chinese.textContent!,/2026 年 10 月 1 日/);assert.match(chinese.textContent!,/周四/);
});

test("news pages carry NewsArticle data matching their visible dates and source", async () => {
  const item = await fetch(`${origin}/items/seo-sample`, { headers: { "Accept-Language": "zh-CN" } });
  assert.equal(item.status, 200);
  const itemLd = jsonLd(await item.text());
  const article = itemLd.find((e) => e["@type"] === "NewsArticle")!;
  assert.ok(article, "item NewsArticle");
  assert.equal(article.headline, "示例标题");
  assert.equal(article.datePublished, "2026-10-09T01:00:00.000Z");
  assert.equal(article.isBasedOn, "https://example.com/report");
  assert.equal(article.inLanguage, "zh-CN");
  assert.match(String(article.url), /\/items\/seo-sample$/);
  assert.ok(itemLd.some((e) => e["@type"] === "BreadcrumbList"));
  const storyResponse = await fetch(`${origin}/story/seo-story`, { headers: { "Accept-Language": "zh-CN" } });
  assert.equal(storyResponse.status, 200);
  const storyHtml = await storyResponse.text();
  // The collection is dated modified, never published. The article carries the earliest coverage and the latest update.
  const storyLd = jsonLd(storyHtml);
  const event = storyLd.find((e) => e["@type"] === "CollectionPage")!;
  assert.ok(event, "event CollectionPage");
  assert.equal("datePublished" in event, false);
  assert.equal(event.dateModified, "2026-10-09T00:00:00.000Z");
  assert.equal(event.description, "事件综述");
  const storyArticle = storyLd.find((e) => e["@type"] === "NewsArticle")!;
  assert.equal(storyArticle.headline, "示例事件");
  assert.equal(storyArticle.datePublished, "2026-10-08T00:00:00.000Z");
  assert.equal(storyArticle.dateModified, "2026-10-09T00:00:00.000Z");
  assert.equal((storyArticle.publisher as { "@id": string })["@id"], storyLd.find((e) => e["@type"] === "Organization")!["@id"]);
  assert.match(storyHtml, /property="article:published_time" content="2026-10-08T00:00:00.000Z"/);
  assert.match(storyHtml, /property="article:modified_time" content="2026-10-09T00:00:00.000Z"/);
});

test("the e/acc concept pages keep their English titles, text language and structured data", async () => {
  const pages = [
    { path: "/what-is-eacc", title: "e/acc Meaning: What Is Effective Accelerationism? | e-acc.ai", type: "FAQPage", count: 8 },
    { path: "/eacc-vs-dacc", title: "e/acc vs d/acc: What&#x27;s the Difference? | e-acc.ai", type: "FAQPage", count: 5 },
    { path: "/eacc-vs-ea", title: "e/acc vs EA (Effective Altruism): What&#x27;s the Difference? | e-acc.ai", type: "FAQPage", count: 6 },
    { path: "/eacc-manifesto", title: "e/acc Manifesto: The Principles and Tenets, Explained | e-acc.ai", type: "FAQPage", count: 5 },
    { path: "/eacc-token", title: "e/acc Token: Is There an Official e/acc Coin? | e-acc.ai", type: "FAQPage", count: 4 },
    { path: "/eacc-glossary", title: "e/acc Glossary: Accelerationism Terms, Defined | e-acc.ai", type: "DefinedTermSet", count: 16 },
  ];
  for (const page of pages) {
    // A Chinese interface still gets the English page: the body, title and og:locale describe the text.
    const res = await fetch(`${origin}${page.path}`, { headers: { "Accept-Language": "zh-CN" } });
    assert.equal(res.status, 200, page.path);
    sharedCache(res, 300);
    const html = await res.text();
    assert.ok(html.includes(`<title>${page.title}</title>`), page.path);
    assert.match(html, new RegExp(`<link rel="canonical" href="[^"]*${page.path}"/>`));
    assert.match(html, /<meta property="og:locale" content="en"\/>/);
    // The share image is the site's card in the page's language: /og.png never existed.
    assert.ok(html.includes(`<meta property="og:image" content="${site}/og/site.png?lang=en"/>`), page.path);
    assert.match(html, /<article class="pb-14" lang="en">/);
    const english = await (await fetch(`${origin}${page.path}`, { headers: { "Accept-Language": "en" } })).text();
    assert.doesNotMatch(english, /English editions appear when available/, page.path);
    const main = jsonLd(html).find((e) => e["@type"] === page.type)!;
    assert.ok(main, `${page.path} ${page.type}`);
    assert.equal((main.about as { name: string }).name, "Effective accelerationism");
    const entries = (main.mainEntity ?? main.hasDefinedTerm) as unknown[];
    assert.equal(entries.length, page.count, page.path);
  }
  const glossary = await (await fetch(`${origin}/eacc-glossary`)).text();
  for (const id of ["decel", "doomer", "pdoom", "uacc"]) assert.match(glossary, new RegExp(`<li id="${id}">`));
  assert.equal((await fetch(`${origin}/eacc-unknown`)).status, 404);
  // Opening a concept page from the site's menu is a client-side navigation: it asks for the page's data.
  for (const path of ["/what-is-eacc", "/eacc-vs-dacc", "/eacc-vs-ea", "/eacc-manifesto", "/eacc-token", "/eacc-glossary"]) {
    for (const query of ["", "?_routes=concept-" + path.slice(1)]) {
      const res = await fetch(`${origin}${path}.data${query}`);
      assert.equal(res.status, 200, `${path}.data${query}`);
      sharedCache(res, 300);
      const { value } = await UNSAFE_decodeViaTurboStream(res.body!, globalThis);
      const result = value as Record<string, { data: { slug: string; lang: string; expiresAt: number } }>;
      const concept = result[`concept-${path.slice(1)}`]!.data;
      assert.equal(concept.slug, path.slice(1));
      assert.equal(concept.lang, "en");
      assert.ok(concept.expiresAt > Date.now() && concept.expiresAt <= Date.now() + 300_000);
    }
  }
  assert.equal((await fetch(`${origin}/eacc-unknown.data`)).status, 404);
});

test("navigation streams are plain text for download managers, including errors", async () => {
  for (const [pathname, status] of [["/_.data?_routes=root", 200], ["/items/missing.data", 404]] as const) {
    const res = await fetch(origin + pathname);
    assert.equal(res.status, status, pathname);
    assert.equal(res.headers.get("Content-Type"), "text/plain; charset=utf-8", pathname);
    assert.equal(res.headers.get("Content-Disposition"), null, pathname);
    assert.ok((await res.text()).length > 0, pathname);
  }
  const download = await fetch(origin + "/api/site/download");
  assert.equal(download.headers.get("Content-Type"), "text/markdown; charset=utf-8");
  assert.equal(download.headers.get("Content-Disposition"), 'attachment; filename="article.md"');
  assert.equal(await download.text(), "# Article");
});

// A tab opened before a page lost its loader still asks for that page's result, and its router rejects
// a missing one before React's release recovery can run.
test("a page without a loader still answers navigation with an empty result", async () => {
  const res = await fetch(`${origin}/terms.data?_routes=routes%2Fterms`);
  assert.equal(res.status, 200);
  const { value } = await UNSAFE_decodeViaTurboStream(res.body!, globalThis);
  const result = value as Record<string, { data: unknown }>;
  assert.ok("routes/terms" in result, "an already open router must be able to unwrap its requested route");
  assert.equal(result["routes/terms"]!.data, null);
});

test("the Chinese concept pages are Chinese editions that name the English ones as alternates", async () => {
  const pages = [
    { slug: "what-is-eacc", title: "什么是 e/acc？有效加速主义详解 | e-acc.ai", enTitle: "e/acc Meaning: What Is Effective Accelerationism? | e-acc.ai", type: "FAQPage", count: 8 },
    { slug: "eacc-vs-dacc", title: "e/acc 与 d/acc：加速主义的两大阵营 | e-acc.ai", enTitle: "e/acc vs d/acc: What&#x27;s the Difference? | e-acc.ai", type: "FAQPage", count: 5 },
    { slug: "eacc-vs-ea", title: "e/acc 与 EA（有效利他主义）：区别在哪里 | e-acc.ai", enTitle: "e/acc vs EA (Effective Altruism): What&#x27;s the Difference? | e-acc.ai", type: "FAQPage", count: 6 },
    { slug: "eacc-manifesto", title: "e/acc 宣言：原则与信条详解 | e-acc.ai", enTitle: "e/acc Manifesto: The Principles and Tenets, Explained | e-acc.ai", type: "FAQPage", count: 5 },
    { slug: "eacc-token", title: "e/acc 代币：有官方的 e/acc 币吗？| e-acc.ai", enTitle: "e/acc Token: Is There an Official e/acc Coin? | e-acc.ai", type: "FAQPage", count: 4 },
    { slug: "eacc-glossary", title: "e/acc 术语表：加速主义术语释义 | e-acc.ai", enTitle: "e/acc Glossary: Accelerationism Terms, Defined | e-acc.ai", type: "DefinedTermSet", count: 16 },
  ];
  for (const page of pages) {
    // The address decides the language: a crawler (no preference), an English reader or a stale cookie
    // change neither the Chinese page's body nor its frame.
    for (const headers of [{} as Record<string, string>, { "Accept-Language": "en-US,en;q=0.9" }, { Cookie: "eacc_language=en" }]) {
      const res = await fetch(`${origin}/zh/${page.slug}`, { headers });
      assert.equal(res.status, 200, page.slug);
      sharedCache(res, 300);
      const html = await res.text();
      const document = parseHTML(html).document;
      assert.equal(document.documentElement.lang, "zh-CN");
      assert.ok(html.includes(`<title>${page.title}</title>`), page.slug);
      assert.match(html, new RegExp(`<link rel="canonical" href="[^"]*/zh/${page.slug}"/>`));
      assert.equal(document.querySelector('meta[property="og:image"]')?.getAttribute("content"), `${site}/og/site.png?lang=zh`);
      assert.equal(document.querySelector("article.pb-14")?.getAttribute("lang"), "zh-CN");
      assert.match(document.querySelector("article.pb-14 h2")!.textContent!, /\p{Script=Han}/u, "headings are Chinese");
      const main = jsonLd(html).find((e) => e["@type"] === page.type)!;
      assert.ok(main, `${page.slug} ${page.type}`);
      assert.equal(main.inLanguage, "zh-CN");
      assert.equal(((main.mainEntity ?? main.hasDefinedTerm) as unknown[]).length, page.count, page.slug);
      assert.equal(alternate(document, "en")?.getAttribute("href"), `${site}/${page.slug}`);
      assert.equal(alternate(document, "zh-CN")?.getAttribute("href"), `${site}/zh/${page.slug}`);
      assert.equal(alternate(document, "x-default")?.getAttribute("href"), `${site}/${page.slug}`);
      assert.equal(document.querySelector("article > p > a")?.getAttribute("href"), `/${page.slug}`, "links to the English edition");
    }
    // The English edition keeps its address, title, canonical and language, whatever the reader prefers, and names the Chinese one.
    const en = await (await fetch(`${origin}/${page.slug}`, { headers: { "Accept-Language": "zh-CN", Cookie: "eacc_language=zh" } })).text();
    const enDocument = parseHTML(en).document;
    assert.equal(enDocument.documentElement.lang, "en");
    assert.ok(en.includes(`<title>${page.enTitle}</title>`), page.slug);
    assert.match(en, new RegExp(`<link rel="canonical" href="[^"]*/${page.slug}"/>`));
    assert.equal(enDocument.querySelector("article.pb-14")?.getAttribute("lang"), "en");
    assert.equal(alternate(enDocument, "zh-CN")?.getAttribute("href"), `${site}/zh/${page.slug}`);
    assert.equal(alternate(enDocument, "x-default")?.getAttribute("href"), `${site}/${page.slug}`);
    assert.equal(enDocument.querySelector("article > p > a")?.getAttribute("href"), `/zh/${page.slug}`, "links to the Chinese edition");
    assert.match(enDocument.querySelector("article > p > a")!.textContent!, /Read in Chinese/);
    assert.doesNotMatch(en, /阅读中文版/);
    // Client-side navigation asks for the data.
    for (const query of ["", `?_routes=zh-concept-${page.slug}`]) {
      const res = await fetch(`${origin}/zh/${page.slug}.data${query}`);
      assert.equal(res.status, 200, `${page.slug}.data${query}`);
      sharedCache(res, 300);
      const { value } = await UNSAFE_decodeViaTurboStream(res.body!, globalThis);
      const result = value as Record<string, { data: { slug: string; lang: string; expiresAt: number } }>;
      const concept = result[`zh-concept-${page.slug}`]!.data;
      assert.equal(concept.slug, page.slug);
      assert.equal(concept.lang, "zh");
      assert.ok(concept.expiresAt > Date.now() && concept.expiresAt <= Date.now() + 300_000);
    }
  }
  assert.equal((await fetch(`${origin}/zh/eacc-unknown`)).status, 404);
  assert.equal((await fetch(`${origin}/zh/eacc-unknown.data`)).status, 404);
  // The Chinese glossary keeps the English page's term ids, so a link to #decel works in both.
  const glossary = await (await fetch(`${origin}/zh/eacc-glossary`)).text();
  for (const id of ["decel", "doomer", "pdoom", "uacc"]) assert.match(glossary, new RegExp(`<li id="${id}">`));
  // The site's menu and the onboarding link follow the language of the address.
  const zhHome = await (await fetch(`${origin}/zh`)).text();
  const enHome = await (await fetch(`${origin}/`, { headers: { "Accept-Language": "zh-CN" } })).text();
  assert.match(zhHome, /href="\/zh\/what-is-eacc"/);
  assert.match(enHome, /href="\/what-is-eacc"/);
  assert.doesNotMatch(enHome, /href="\/zh\/what-is-eacc"/);
});

test("missing routes cannot be hidden by a root-only request; errors and redirects stay uncached", async () => {
  for (const pathname of ["/items/missing.data?_routes=root", "/does-not-exist.data?_routes=root", "/items/missing"]) {
    const res = await fetch(origin + pathname);
    assert.equal(res.status, 404, pathname);
    assert.equal(res.headers.get("Cache-Control"), "private, no-store");
    assert.equal(res.headers.get("X-Accel-Expires"), "0");
    await res.text();
  }
  for (const [pathname, target] of [["/story/merged.data?_routes=root", "/story/surviving-story"], ["/_.data?q=search&_routes=root", "/all?q=search"]]) {
    const res = await fetch(origin + pathname);
    assert.equal(res.status, 202);
    assert.equal(res.headers.get("Cache-Control"), "private, no-store");
    assert.match(await res.text(), new RegExp(target.replace("?", "\\?")));
  }
});

test("admin data and actions never become public cache entries", async () => {
  if (ADMIN) {
    const admin = await fetch(`${origin}/admin/sources.data?_routes=admin-layout`);
    assert.equal(admin.status, 202);
    assert.equal(admin.headers.get("Cache-Control"), "private, no-store");
    assert.equal(admin.headers.get("X-Accel-Expires"), "0");
    assert.match(await admin.text(), /api\/auth\/login/);
  } else {
    const none = await fetch(`${origin}/admin/sources`);
    assert.equal(none.status, 404, "a site without admin pages has none");
    await none.text();
  }
  const action = await fetch(`${origin}/hot.data`, { method: "POST" });
  assert.equal(action.status, 405);
  assert.equal(action.headers.get("Cache-Control"), "private, no-store");
  assert.equal(action.headers.get("X-Accel-Expires"), "0");
  await action.text();
});

test("slow sibling loaders preserve upstream deadlines and long-lived pages cap browser reuse", async () => {
  metaDelayMs = 100;
  try {
    for (const pathname of ["/", "/_.data?_routes=routes%2Fhome", "/items/long-lived.data"]) {
      const res = await fetch(origin + pathname);
      assert.equal(res.status, 200);
      sharedCache(res, pathname.startsWith("/items/") ? 600 : 20);
      if (!pathname.startsWith("/items/")) assert.equal(res.headers.get("X-Accel-Expires"), `@${deadline}`);
      await res.text();
    }
    for (const pathname of ["/", "/_.data"]) {
      deadline = Math.floor(Date.now() / 1000) + 2;
      metaDelayMs = 2100;
      const res = await fetch(origin + pathname);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("Cache-Control"), "no-cache");
      assert.equal(res.headers.get("X-Accel-Expires"), "0");
      await res.text();
    }
  } finally {
    metaDelayMs = 0;
  }
});

test("a deadline spent in the upstream cache cannot be renewed by HTML or Router data", async () => {
  deadline = Math.floor(Date.now() / 1000) - 1;
  for (const pathname of ["/", "/_.data"]) {
    const res = await fetch(origin + pathname);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Cache-Control"), "no-cache");
    assert.equal(res.headers.get("X-Accel-Expires"), "0");
    await res.text();
  }
});

test("identical feedback forms keep noindex while sign-in stays private", async () => {
  const feedback = await fetch(origin + "/feedback");
  assert.equal(feedback.status, 200);
  assert.match(await feedback.text(), /name="robots" content="noindex/);
  sharedCache(feedback, 300);
  const login = await fetch(origin + "/admin/login");
  assert.equal(login.status, 200);
  assert.equal(login.headers.get("Cache-Control"), "private, no-store");
  assert.equal(login.headers.get("X-Robots-Tag"), "noindex, nofollow");
  await login.text();
});

test("a visitor cannot name its own address to the api without a trusted proxy in front", async () => {
  const res = await fetch(`${origin}/api/site/echo-client`, { headers: { "X-Forwarded-For": "6.6.6.6", "X-Real-IP": "6.6.6.6" } });
  assert.deepEqual(await res.json(), { forwarded: "127.0.0.1", real: "127.0.0.1" });
});

test("pages and Router data report their api reads and time to headers; each request counts its own reads", async () => {
  const paths = ["/", "/_.data", "/hot"];
  const timingOf = (res: Response) => {
    const timing = /^api;dur=(\d+\.\d);desc="(\d+) reads", total;dur=(\d+\.\d)$/.exec(res.headers.get("Server-Timing") ?? "");
    assert.ok(timing, `${res.url}: ${res.headers.get("Server-Timing") ?? "missing"}`);
    return { api: Number(timing[1]), reads: Number(timing[2]), total: Number(timing[3]) };
  };
  // Alone, a page's read count is what the api received for it.
  const reads: number[] = [];
  for (const path of paths) {
    const before = apiRequests.length;
    const res = await fetch(origin + path);
    await res.arrayBuffer();
    assert.equal(timingOf(res).reads, apiRequests.length - before, path);
    assert.ok(timingOf(res).reads > 0, path);
    reads.push(timingOf(res).reads);
  }
  // Concurrent requests keep separate records, and the delayed site meta read shows in both durations.
  metaDelayMs = 30;
  try {
    const responses = await Promise.all(paths.map((path) => fetch(origin + path)));
    for (const [index, res] of responses.entries()) {
      assert.equal(res.status, 200);
      const timing = timingOf(res);
      assert.equal(timing.reads, reads[index], paths[index]);
      assert.ok(timing.api >= 30 && timing.total >= 30, res.headers.get("Server-Timing")!);
      await res.arrayBuffer();
    }
  } finally {
    metaDelayMs = 0;
  }
  const asset = await fetch(origin + mediaPath);
  assert.equal(asset.headers.get("Server-Timing"), null);
  await asset.arrayBuffer();
});

test("API, feeds and static assets keep their own cache policy", async () => {
  const apiResponse = await fetch(origin + "/api/site/cache-example", { headers: { cookie: "eacc_language=zh" } });
  assert.equal(apiResponse.headers.get("Cache-Control"), "public, max-age=30, s-maxage=60");
  const feed = await fetch(origin + "/feed/picks.xml");
  assert.equal(feed.headers.get("Cache-Control"), "public, max-age=60");
  assert.equal(await feed.text(), "<rss/>");
  const asset = (await readdir(new URL("../build/client/assets/", import.meta.url))).find((name) => name.endsWith(".css"));
  assert.ok(asset);
  const otherPath = `/cache-test-${process.pid}.txt`;
  const otherFile = new URL(`../build/client${otherPath}`, import.meta.url);
  await writeFile(otherFile, "static cache test");
  try {
    for (const [pathname, cacheControl] of [
      [mediaPath, mediaCacheControl],
      [`/assets/${asset}`, "public, max-age=31536000, immutable"],
      [otherPath, "public, max-age=3600"],
    ]) {
      const res = await fetch(origin + pathname, { headers: { cookie: "eacc_language=zh" } });
      const info = await stat(new URL(`../build/client${pathname}`, import.meta.url));
      assert.equal(res.status, 200, pathname);
      assert.equal(res.headers.get("Cache-Control"), cacheControl, pathname);
      assert.equal(res.headers.get("Last-Modified"), info.mtime.toUTCString(), pathname);
      assert.match(res.headers.get("ETag")!, /^W\/"\d+-[a-z0-9.]+"$/, pathname);
      assert.equal((await res.arrayBuffer()).byteLength, info.size, pathname);
    }
  } finally {
    await rm(otherFile);
  }
});

test("static validators return bodyless 304s for GET and HEAD with cache headers", async () => {
  const initial = await fetch(origin + mediaPath, { method: "HEAD" });
  assert.equal(initial.status, 200);
  const etag = initial.headers.get("ETag")!;
  const modified = initial.headers.get("Last-Modified")!;
  const validators: Record<string, string>[] = [
    { "If-None-Match": etag },
    { "If-None-Match": etag.slice(2) },
    { "If-None-Match": `"old", ${etag}`, "If-Modified-Since": new Date(0).toUTCString() },
    { "If-None-Match": "*" },
    { "If-Modified-Since": modified },
  ];
  for (const method of ["GET", "HEAD"]) {
    for (const headers of validators) {
      const res = await fetch(origin + mediaPath, { method, headers });
      assert.equal(res.status, 304);
      assert.equal(res.headers.get("Cache-Control"), mediaCacheControl);
      assert.equal(res.headers.get("ETag"), etag);
      assert.equal(res.headers.get("Last-Modified"), modified);
      assert.equal(res.headers.get("Content-Length"), null);
      assert.equal(await res.text(), "");
    }
  }
});

test("nonmatching entity tags take precedence over dates; stale and invalid dates send the file", async () => {
  const initial = await fetch(origin + mediaPath);
  const body = Buffer.from(await initial.arrayBuffer());
  const modified = initial.headers.get("Last-Modified")!;
  const validators: Record<string, string>[] = [
    { "If-None-Match": 'W/"old"', "If-Modified-Since": modified },
    { "If-Modified-Since": new Date(Date.parse(modified) - 1000).toUTCString() },
    { "If-Modified-Since": "invalid date" },
  ];
  for (const method of ["GET", "HEAD"]) {
    for (const headers of validators) {
      const res = await fetch(origin + mediaPath, { method, headers });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("Content-Length"), String(body.length));
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), method === "HEAD" ? Buffer.alloc(0) : body);
    }
  }
});

test("static byte ranges keep working with matching validators", async () => {
  const initial = await fetch(origin + mediaPath);
  const body = Buffer.from(await initial.arrayBuffer());
  const etag = initial.headers.get("ETag")!;
  for (const method of ["GET", "HEAD"]) {
    for (const [range, start, end] of [
      ["bytes=0-7", 0, 7],
      ["bytes=8-", 8, body.length - 1],
      ["bytes=-8", body.length - 8, body.length - 1],
    ] as const) {
      const res = await fetch(origin + mediaPath, { method, headers: { Range: range, "If-None-Match": etag } });
      assert.equal(res.status, 206);
      assert.equal(res.headers.get("Content-Range"), `bytes ${start}-${end}/${body.length}`);
      assert.equal(res.headers.get("Content-Length"), String(end - start + 1));
      assert.equal(res.headers.get("Cache-Control"), mediaCacheControl);
      assert.equal(res.headers.get("Accept-Ranges"), "bytes");
      assert.equal(res.headers.get("ETag"), etag);
      assert.equal(res.headers.get("Last-Modified"), initial.headers.get("Last-Modified"));
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), method === "HEAD" ? Buffer.alloc(0) : body.subarray(start, end + 1));
    }
  }
  const invalid = await fetch(origin + mediaPath, { headers: { Range: `bytes=${body.length}-` } });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get("Content-Range"), `bytes */${body.length}`);
  assert.equal(invalid.headers.get("ETag"), etag);
  assert.equal(await invalid.text(), "");
});

 test("product directory lists upcoming products with logos and no product links", async () => {
  const res = await fetch(origin + "/products", { headers: { "Accept-Language": "en" } });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Built to accelerate/);
  assert.match(html, /RoboLabX/);
  assert.match(html, /src="\/media\/products\/twin.svg"/);
  assert.match(html, /Coming soon/);
  assert.doesNotMatch(html, /twin\.e-acc\.ai|k12\.e-acc\.ai|github\.com\/seasonsolt\/(twin|tachi|lancer|skills)/);
  assert.doesNotMatch(html, /AudioStudio|Retake|seasonsolt\/legal/i);
  assert.match(html, /rel="canonical" href="[^"]+\/products"/);
});

test("public URLs and Router data stay English despite Chinese cookies and browser language", async () => {
  for (const [path, seconds] of [["/", 20], ["/all", 180], ["/items/native-en", 600], ["/weekly", 600], ["/monthly", 600], ["/topics/robots", 180], ["/about", 300]] as const) {
    const headers = { Cookie: "eacc_language=zh; admin_session=private", "Accept-Language": "zh-CN" };
    const htmlResponse = await fetch(origin + path, { headers });
    assert.equal(htmlResponse.status, 200, path);
    const document = parseHTML(await htmlResponse.text()).document;
    assert.equal(document.documentElement.lang, "en", path);
    const dataPath = path === "/" ? "/_.data" : `${path}.data`;
    const response = await fetch(origin + dataPath + "?_routes=root", { headers });
    assert.equal(response.status, 200, dataPath);
    sharedCache(response, seconds);
    const decoded = (await UNSAFE_decodeViaTurboStream(response.body!, globalThis)).value as { root: { data: { locale: string } } };
    assert.equal(decoded.root.data.locale, "en", dataPath);
  }
});

test("Chinese menu links request working data routes with distinct IDs and explicit API language", async () => {
  const response = await fetch(origin + "/zh", { headers: { Cookie: "eacc_language=en", "Accept-Language": "en-US" } });
  const document = parseHTML(await response.text()).document;
  assert.equal(document.documentElement.lang, "zh-CN");
  for (const path of ["/zh/all", "/zh/topics", "/zh/subscribe", "/zh/about", "/zh/changelog", "/zh/what-is-eacc"]) {
    assert.ok(document.querySelector(`a[href="${path}"]`), path);
    const before = apiRequests.length;
    const data = await fetch(origin + path + ".data?_routes=root");
    assert.equal(data.status, 200, path);
    const body = await data.text();
    if (path !== "/zh/subscribe") assert.match(body, /zh-routes|zh-concept/);
    const publicReads = apiRequests.slice(before).filter((url) => url.startsWith("/api/site/"));
    assert.ok(publicReads.every((url) => new URL(url, origin).searchParams.get("lang") === (path.startsWith("/zh/") ? "zh" : "en")), path);
  }
  for (const path of ["/zh.data", "/zh/_.data"]) {
    const response = await fetch(origin + path + "?_routes=root");
    assert.equal(response.status, 200, path);
    assert.match(await response.text(), /zh-routes\/home/);
  }
});

test("report kind, topic pagination and redirects retain Chinese paths in HTML and data", async () => {
  for (const [kind, key] of [["weekly", "2026-W39"], ["monthly", "2026-09"]]) {
    const before = apiRequests.length;
    for (const suffix of ["", ".data?_routes=root"]) {
      const response = await fetch(`${origin}/zh/${kind}/${key}${suffix}`);
      assert.equal(response.status, 200);
      assert.match(await response.text(), /中文报告/);
    }
    assert.ok(apiRequests.slice(before).some((path) => path.startsWith(`/api/site/reports/${kind}/${key}?lang=zh`)));
    assert.ok(!apiRequests.slice(before).some((path) => path.startsWith("/api/site/reports/daily")));
  }
  const topic = parseHTML(await (await fetch(origin + "/zh/topics/robots/page/2")).text()).document;
  assert.ok(topic.querySelector('a[href="/zh/topics/robots"]'));
  assert.match(topic.querySelector('link[rel="canonical"]')!.getAttribute("href")!, /\/zh\/topics\/robots\/page\/2$/);
  const timeless = await fetch(origin + "/zh/all?at=2023-02-16&category=industry&page=27", { redirect: "manual" });
  assert.equal(timeless.status, 301);
  assert.equal(timeless.headers.get("location"), "/zh/all?category=industry&page=27");
  for (const [path, target, status] of [["/zh/topics/robots/page/1?q=robot", "/zh/topics/robots?q=robot", 308], ["/zh?q=robot", "/zh/all?q=robot", 302], ["/zh/story/merged", "/zh/story/surviving-story", 308], ["/zh/all/?q=robot", "/zh/all?q=robot", 301]] as const) {
    const response = await fetch(origin + path, { redirect: "manual" });
    assert.equal(response.status, status, path);
    assert.equal(response.headers.get("location"), target, path);
    const url = new URL(path, origin);
    const data = await fetch(origin + `${url.pathname === "/zh" ? "/zh/_.data" : url.pathname + ".data"}${url.search}`);
    assert.equal(data.status, 202, path);
    assert.ok((await data.text()).includes(target), path);
  }
  const goneStory = await fetch(origin + "/story/retired");
  assert.equal(goneStory.status, 410);
  assert.equal(goneStory.headers.get("x-robots-tag"), "noindex");
  assert.match(await goneStory.text(), /No longer available|内容已下线/);
});

test("native English originals do not carry a pending marker and fallback language is honest", async () => {
  const english = parseHTML(await (await fetch(origin + "/items/native-en")).text()).document;
  assert.doesNotMatch(english.querySelector("main")!.textContent!, /edition pending/);
  assert.equal(english.querySelector('article[lang="en"]')?.getAttribute("lang"), "en");
  assert.equal(english.querySelector('meta[property="og:locale"]')?.getAttribute("content"), "en");
  assert.equal(jsonLd(english.toString()).find((value) => value["@type"] === "NewsArticle")!.inLanguage, "en");
  assert.equal(alternate(english, "zh-CN"), undefined);
  const fallback = parseHTML(await (await fetch(origin + "/items/legacy-zh")).text()).document;
  assert.match(fallback.querySelector("main")!.textContent!, /English edition pending/);
  assert.equal(fallback.querySelector('meta[property="og:locale"]')?.getAttribute("content"), "zh_CN");
  assert.equal(fallback.querySelector('article[lang="zh-CN"]')?.getAttribute("lang"), "zh-CN");
  assert.equal(alternate(fallback, "zh-CN"), undefined);
  const chineseFallback = parseHTML(await (await fetch(origin + "/zh/items/native-en")).text()).document;
  assert.match(chineseFallback.querySelector("main")!.textContent!, /中文版本尚未就绪/);
  assert.equal(chineseFallback.querySelector('meta[property="og:locale"]')?.getAttribute("content"), "en");
});

test("the manifesto comes in two editions with the same sections and a complete Article", async () => {
  const editions = [
    { path: "/manifesto", lang: "en", title: "The Adventist Manifesto: Humans and AI as Symbionts | e-acc.ai", other: "/zh/manifesto", definition: /^The Adventists are accelerationists/ },
    { path: "/zh/manifesto", lang: "zh-CN", title: "降临派宣言：人与 AI 的共生演化 | e-acc.ai", other: "/manifesto", definition: /^降临派是这样一种加速主义/ },
  ];
  const sections: string[][] = [];
  for (const edition of editions) {
    // The address decides the language, whatever the reader prefers.
    const res = await fetch(`${origin}${edition.path}`, { headers: { "Accept-Language": edition.lang === "en" ? "zh-CN" : "en-US" } });
    assert.equal(res.status, 200, edition.path);
    sharedCache(res, 300);
    const html = await res.text();
    const document = parseHTML(html).document;
    assert.equal(document.documentElement.lang, edition.lang);
    assert.ok(html.includes(`<title>${edition.title}</title>`), edition.path);
    assert.match(html, new RegExp(`<link rel="canonical" href="${site}${edition.path}"/>`));
    assert.equal(document.querySelector('meta[property="og:image"]')?.getAttribute("content"), `${site}/media/art/walk-odyssey-og.jpg`);
    assert.equal(alternate(document, "en")?.getAttribute("href"), `${site}/manifesto`);
    assert.equal(alternate(document, "zh-CN")?.getAttribute("href"), `${site}/zh/manifesto`);
    assert.equal(document.querySelectorAll("h1").length, 1);
    assert.ok(document.querySelector(`a[href="${edition.other}"]`), `${edition.path} links to the other edition`);
    // The article opens with a definition that reads on its own, for answer engines to quote.
    assert.match(document.querySelector("article > p")!.textContent!, edition.definition);
    sections.push([...document.querySelectorAll("article section[id]")].map((s) => s.id));
    // Google checks an Article and its author and publisher by their own types: every field it asks for is filled.
    const article = jsonLd(html).find((e) => e["@type"] === "Article")!;
    assert.ok(article, edition.path);
    for (const key of ["headline", "description", "url", "image", "datePublished", "dateModified", "inLanguage"]) assert.ok(article[key], `${edition.path} ${key}`);
    const author = article.author as Record<string, string>;
    const publisher = article.publisher as Record<string, string>;
    assert.equal(author["@type"], "Person");
    assert.ok(author.name && author.url);
    assert.equal(publisher["@type"], "Organization");
    assert.ok(publisher.name && publisher.url && publisher.logo);
    assert.equal((await fetch(`${origin}${edition.path}.data`)).status, 200);
  }
  assert.equal(sections[0]!.length, 6);
  assert.deepEqual(sections[1], sections[0], "the editions keep the same anchors");
});

test("existing editions have reciprocal hreflang, self canonicals and localized structured URLs", async () => {
  for (const prefix of ["", "/zh"]) {
    const response = await fetch(origin + prefix + "/items/bilingual");
    const html = await response.text();
    const document = parseHTML(html).document;
    assert.match(document.querySelector('link[rel="canonical"]')!.getAttribute("href")!, new RegExp(`${prefix}/items/bilingual$`));
    assert.match(alternate(document, "en")!.getAttribute("href")!, /(?<!\/zh)\/items\/bilingual$/);
    assert.match(alternate(document, "zh-CN")!.getAttribute("href")!, /\/zh\/items\/bilingual$/);
    assert.match(alternate(document, "x-default")!.getAttribute("href")!, /(?<!\/zh)\/items\/bilingual$/);
    const article = jsonLd(html).find((entry) => entry["@type"] === "NewsArticle")!;
    assert.equal(article.inLanguage, prefix ? "zh-CN" : "en");
    assert.match(String(article.url), new RegExp(`${prefix}/items/bilingual$`));
  }
});

test("concepts name their Chinese mirrors and legal pages disclose the preserved Chinese template", async () => {
  for (const path of ["/what-is-eacc", "/eacc-vs-dacc", "/eacc-vs-ea", "/eacc-manifesto", "/eacc-token", "/eacc-glossary"]) {
    const response = await fetch(origin + path);
    const document = parseHTML(await response.text()).document;
    assert.equal(alternate(document, "zh-CN")?.getAttribute("href"), `${site}/zh${path}`);
    assert.equal(document.querySelector('option[value="zh"]')?.hasAttribute("disabled"), false);
    assert.equal((await fetch(origin + "/zh" + path)).status, 200);
    assert.equal((await fetch(origin + "/zh" + path + ".data?_routes=root")).status, 200);
  }
  for (const path of ["/terms", "/privacy"]) {
    const english = parseHTML(await (await fetch(origin + path)).text()).document;
    assert.match(english.querySelector("main")!.textContent!, /This document is available in Chinese/);
    assert.ok(english.querySelector('.prose[lang="zh-CN"]'));
    assert.equal(alternate(english, "zh-CN"), undefined);
    assert.equal(english.querySelector('meta[property="og:locale"]')?.getAttribute("content"), "zh_CN");
    assert.equal((await fetch(origin + "/zh" + path + ".data?_routes=root")).status, 200);
  }
  for (const path of ["/zh/admin/login", "/zh/api/site/meta", "/zh/assets/unknown.js"]) assert.equal((await fetch(origin + path)).status, 404);
  const admin = parseHTML(await (await fetch(origin + "/admin/login")).text()).document;
  assert.equal(admin.documentElement.lang, "zh-CN");
});

test("English public UI and empty states use English copy", async () => {
  for (const path of ["/", "/all", "/topics", "/topics/robots", "/about", "/products", "/more", "/subscribe", "/daily", "/weekly", "/monthly", "/daily/2026-09-01"]) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200, path);
    const document = parseHTML(await response.text()).document;
    const text = document.querySelector("main")!.textContent!;
    const remaining = text.match(/.{0,20}[\p{Script=Han}].{0,20}/gu) ?? [];
    assert.deepEqual(remaining, [], path);
    for (const copy of [document.title, document.querySelector('meta[name="description"]')?.getAttribute("content") ?? ""]) {
      assert.deepEqual(copy.match(/.{0,20}[\p{Script=Han}].{0,20}/gu) ?? [], [], `${path} metadata`);
    }
  }
});


test("actual returned language takes precedence over canonical language for readiness and body labels", async () => {
  const ready = parseHTML(await (await fetch(origin + "/items/actual-en")).text()).document;
  assert.doesNotMatch(ready.querySelector("main")!.textContent!, /edition pending/);
  assert.equal(ready.querySelector('meta[property="og:locale"]')?.getAttribute("content"), "en");
  assert.equal(ready.querySelector('.prose[lang="en"]')?.getAttribute("lang"), "en");
  const unknown = parseHTML(await (await fetch(origin + "/items/unknown-body")).text()).document;
  assert.match(unknown.querySelector("main")!.textContent!, /language unverified/);
  assert.equal(unknown.querySelector('.prose[lang="und"]')?.getAttribute("lang"), "und");
  const foreign = parseHTML(await (await fetch(origin + "/items/foreign-body")).text()).document;
  assert.match(foreign.querySelector("main")!.textContent!, /Body · English edition pending/);
  assert.equal(foreign.querySelector('.prose[lang="fr"]')?.getAttribute("lang"), "fr");
});


test("report metadata and masthead expose the stored opt-in calendar without a fixed offset claim", async () => {
  for (const path of ["/daily", "/zh/daily", "/daily/2026-09-01"]) {
    const html = await (await fetch(`${origin}${path}`)).text();
    assert.match(html, /America\/New_York/);
    assert.doesNotMatch(html, /UTC\+8/);
  }
});


test("RSS discovery and footer links use the actual versioned language endpoint", async () => {
  for (const [path, feed] of [["/", "/feed/v2/picks.xml"], ["/zh", "/feed/v2/zh/picks.xml"]]) {
    const { document } = parseHTML(await (await fetch(`${origin}${path}`)).text());
    assert.equal(document.querySelector('link[type="application/rss+xml"]')!.getAttribute("href"), feed);
    assert.equal([...document.querySelectorAll("footer a")].find(link => link.textContent === "RSS")!.getAttribute("href"), feed);
  }
});


test('the footer RSS link selects the same versioned language as the URL', async () => {
  for (const [path, feed] of [['/more','/feed/v2/picks.xml'],['/zh/more','/feed/v2/zh/picks.xml']]) {
    const { document } = parseHTML(await (await fetch(origin + path)).text());
    assert.equal([...document.querySelectorAll('footer a')].find(link => link.textContent === 'RSS')!.getAttribute('href'),feed);
  }
});


test('mixed historical story developments render with an honest pending notice in each URL edition', async () => {
  for(const [path,notice] of [['/story/mixed-story','English edition pending'],['/zh/story/mixed-story','中文版本尚未就绪']]) {
    const response=await fetch(origin+path); assert.equal(response.status,200);
    const main=parseHTML(await response.text()).document.querySelector('main')!;
    assert.ok(main.textContent!.includes(notice)); assert.match(main.textContent!,/历史事实 1/); assert.match(main.textContent!,/历史事实 2/);
  }
});

test("a signed-in admin is sent past the sign-in page", async () => {
  const api = fakeApi((url, res, req) => {
    if (url.pathname === "/api/admin/me") {
      if (req.headers.cookie?.includes("aihot_admin=fixture")) return { name: "Fixture admin", csrf: "fixture", dev: false };
      res.statusCode = 401;
      return { code: "unauthorized" };
    }
    if (url.pathname === "/api/auth/options") return { password: true, feishu: false };
  });
  const signedIn = await startWebServer(api);
  try {
    const res = await fetch(`${signedIn.origin}/admin/login?return=%2Fadmin%2Fcontent`, { headers: { cookie: "aihot_admin=fixture" }, redirect: "manual" });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "/admin/content");
    await res.text();
    for (const [target, location] of [["javascript:alert(1)", SIGN_IN_HOME], ["//evil.example/admin", SIGN_IN_HOME], ["/x/..//evil.example", SIGN_IN_HOME], ["https://evil.example/admin", "/admin"], ["/free-preview", "/free-preview"]]) {
      const away = await fetch(`${signedIn.origin}/admin/login?return=${encodeURIComponent(target!)}`, { headers: { cookie: "aihot_admin=fixture" }, redirect: "manual" });
      assert.equal(away.headers.get("location"), location, target);
      await away.text();
    }
    const anonymous = await fetch(`${signedIn.origin}/admin/login?return=%2Fadmin`, { redirect: "manual" });
    assert.equal(anonymous.status, 200, "without a session the page still offers the ways in");
    await anonymous.text();
  } finally {
    await signedIn.stop();
  }
});

// Daily artwork owns the public calendar, including DST and cached documents hydrated after midnight.
test("daily artwork uses the configured calendar and stops HTML/data reuse at its next midnight", async () => {
  const now = Date.parse("2026-11-28T04:59:57Z");
  const timeZone = "America/New_York";
  const clock = dailyArtClock(now, timeZone);
  assert.equal(clock.date, "2026-11-27");
  assert.equal(clock.until, Date.parse("2026-11-28T05:00:00Z"));
  assert.equal(dailyArtClock(Date.parse("2026-03-08T05:00:00Z"), timeZone).until - Date.parse("2026-03-08T05:00:00Z"), 23 * 3_600_000);
  const missingMidnight = dailyArtClock(Date.parse("2026-09-06T03:30:00Z"), "America/Santiago");
  assert.equal(missingMidnight.date, "2026-09-05");
  assert.equal(missingMidnight.until, Date.parse("2026-09-06T04:00:00Z"));
  assert.equal(dailyArtClock(missingMidnight.until, "America/Santiago").date, "2026-09-06");
  const frozen = `import { mock } from "node:test"; mock.timers.enable({ apis: ["Date"], now: ${now} });`;
  const api = fakeApi((url) => {
    if (url.pathname === "/api/site/essays") return { essays: [] };
    if (url.pathname === "/api/site/chronicle") return chronicle;
    if (url.pathname === "/api/site/timeline") return {
      filters: { channel: "all", category: url.searchParams.get("category"), tag: null, topic: null },
      cards: [], nextCursor: null, dayCounts: {},
    };
    if (url.pathname === "/api/site/reports/daily/latest-page") return { index: [], report: null };
    if (url.pathname === "/api/site/items/daily-art-item") return { ...seoItem, id: "daily-art-item", category: "paper" };
  });
  const fixture = await startWebServer(api, {
    REPORT_TIME_ZONE: timeZone,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=data:text/javascript,${encodeURIComponent(frozen)}`,
  });
  const theme = dailyArtForDate(clock.date);
  try {
    // The home page is the day's issue; other sections are plain titles with no artwork that says nothing about them.
    for (const [path, issue] of [["/", true], ["/zh", true], ["/essays", false], ["/zh/essays", false], ["/products", false], ["/frontier", false], ["/zh?category=paper", false]] as const) {
      const response = await fetch(fixture.origin + path);
      assert.equal(response.status, 200, path);
      const document = parseHTML(await response.text()).document;
      const banners = [...document.querySelectorAll("[data-daily-art]")];
      assert.equal(banners.length > 0, issue, path);
      assert.equal(document.querySelectorAll("h1").length, 1, path);
      for (const banner of banners) {
        assert.equal(banner.getAttribute("data-daily-art"), theme.id, path);
        assert.equal(banner.getAttribute("data-daily-art-date"), clock.date, path);
        assert.equal(banner.querySelector("img")!.getAttribute("src"), dailyArtBanner(theme, 1600), path);
        const image = banner.querySelector("img")!;
        const srcSet = image.getAttribute("srcSet") ?? image.getAttribute("srcset");
        assert.equal(srcSet, dailyArtSrcSet(theme), path);
        const hints = [...document.querySelectorAll('link[rel="preload"][as="image"]')].filter(link =>
          (link.getAttribute("imageSrcSet") ?? link.getAttribute("imagesrcset")) === srcSet &&
          (link.getAttribute("imageSizes") ?? link.getAttribute("imagesizes")) === image.getAttribute("sizes"));
        assert.equal(hints.length, 1, `${path} has one matching responsive preload`);
      }
      if (path === "/products") assert.match(response.headers.get("Cache-Control")!, /no-store/, path);
      else {
        assert.equal(response.headers.get("X-Accel-Expires"), `@${clock.until / 1000}`, path);
        assert.match(response.headers.get("Cache-Control")!, /s-maxage=3(?:,|$)/, path);
      }
    }
    const dataResponse = await fetch(fixture.origin + "/essays.data");
    const decoded = await UNSAFE_decodeViaTurboStream(dataResponse.body!, globalThis);
    const values = decoded.value as Record<string, { data: { dailyArt?: typeof clock; expiresAt?: number } }>;
    assert.deepEqual(values.root!.data.dailyArt, clock);
    assert.equal(Object.values(values).find(value => value.data?.expiresAt)?.data.expiresAt, clock.until);
    const item = parseHTML(await (await fetch(fixture.origin + "/zh/items/daily-art-item")).text()).document;
    assert.equal(item.querySelector(".item-deck [data-daily-art]"), null);
    assert.equal(item.querySelector(".item-deck img")?.getAttribute("src"), "/media/art/papers-research-plate-1600.webp");
    const manifesto = parseHTML(await (await fetch(fixture.origin + "/manifesto")).text()).document;
    assert.equal(manifesto.querySelector(".manifesto-plate")?.getAttribute("src"), "/media/art/walk-odyssey-hd-1600.webp");

    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ timezoneId: "Asia/Tokyo", viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.clock.install({ time: now });
      await page.goto(fixture.origin + "/daily");
      await page.waitForFunction(() => (globalThis as { __reactRouterDataRouter?: { state: { initialized: boolean } } }).__reactRouterDataRouter?.state.initialized);
      assert.equal(await page.locator("[data-daily-art]").getAttribute("data-daily-art"), theme.id);
      await page.clock.fastForward(4_000);
      const next = dailyArtForDate("2026-11-28");
      await page.waitForFunction(id => document.querySelector("[data-daily-art]")?.getAttribute("data-daily-art") === id, next.id);
      assert.equal(await page.locator("[data-daily-art]").getAttribute("data-daily-art-date"), "2026-11-28");
      await page.waitForFunction(focus => {
        const image = document.querySelector("[data-daily-art] img");
        return image && getComputedStyle(image).objectPosition === `${focus}% 50%`;
      }, next.focus);
      const focus = await page.locator("[data-daily-art] img").evaluate(image => getComputedStyle(image).objectPosition);
      assert.equal(focus, `${next.focus}% 50%`);
      assert.deepEqual(errors, []);
      for (const scenario of [
        { width: 390, ratio: 3, imageWidth: 1600 },
        { width: 1440, ratio: 1, imageWidth: 1600 },
        { width: 1920, ratio: 2, imageWidth: 3840 },
      ] as const) {
        const context = await browser.newContext({ viewport: { width: scenario.width, height: 900 }, deviceScaleFactor: scenario.ratio, isMobile: scenario.width === 390 });
        try {
          const responsive = await context.newPage();
          await responsive.clock.setFixedTime(now);
          const imageRequests: string[] = [];
          responsive.on("request", request => {
            if (request.url().includes(`/daily-editions/${theme.id}-`) && request.url().endsWith(".webp")) imageRequests.push(request.url());
          });
          await responsive.goto(fixture.origin + "/");
          const source = await responsive.locator("[data-daily-art] img").first().evaluate(async image => {
            await (image as HTMLImageElement).decode();
            return (image as HTMLImageElement).currentSrc;
          });
          assert.equal(new URL(source).pathname, dailyArtBanner(theme, scenario.imageWidth));
          assert.deepEqual(imageRequests, [source], "the preload and rendered hero share one network request");
        } finally { await context.close(); }
      }
    } finally { await browser.close(); }
  } finally { await fixture.stop(); }
});

test("dated daily art stays with its issue in both editions while report overviews follow the visit day", async () => {
  const issueDate = "2026-09-01";
  for (const visitDate of ["2026-11-28", "2026-11-29", "2026-12-01"]) {
    const now = Date.parse(`${visitDate}T12:00:00+08:00`);
    const frozen = `import { mock } from "node:test"; mock.timers.enable({ apis: ["Date"], now: ${now} });`;
    const fixture = await startWebServer(createServer(apiResponse), {
      REPORT_TIME_ZONE: "Asia/Shanghai",
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=data:text/javascript,${encodeURIComponent(frozen)}`,
    });
    try {
      for (const prefix of ["", "/zh"]) {
        for (const [path, date] of [[`/daily/${issueDate}`, issueDate], ["/daily", visitDate], ["/weekly/2026-W39", visitDate]]) {
          const response = await fetch(fixture.origin + prefix + path);
          assert.equal(response.status, 200);
          const banner = parseHTML(await response.text()).document.querySelector("[data-daily-art]")!;
          const theme = dailyArtForDate(date!);
          assert.equal(banner.getAttribute("data-daily-art-date"), date);
          assert.equal(banner.getAttribute("data-daily-art"), theme.id);
          assert.equal(banner.querySelector("img")?.getAttribute("src"), dailyArtBanner(theme, 1600));
        }
      }
    } finally { await fixture.stop(); }
  }
});
