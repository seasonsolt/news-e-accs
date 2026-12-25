// The daily's subscribe forms are part of the server HTML, in both editions; the front page and item pages send readers to the daily.
// It adds no image and no second copy of the form (the phone bar mounts only after scrolling).
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { parseHTML } from "linkedom";
import type { FeedItemSummary, ReportCitation, ReportDetail, ReportKind, SiteItemDetail } from "@aihot/contracts/site";
import { subscribeErrorReason, subscribeSource, SUBSCRIBE_SOURCES } from "@aihot/contracts/subscribe";
import { readFileSync } from "node:fs";
import { claimSubscribeView } from "../app/features/subscribe/claim.ts";
import { requestConfirm, requestSubscribe } from "../app/features/subscribe/flow.ts";
import { startWebServer, type WebServer } from "./web-server.ts";

const at = "2026-10-04T00:00:00.000Z";
const item: FeedItemSummary = {
  id: "subscribe-cta-item", title: "可核实的测试报道", summary: "报道摘要", reason: null,
  source: { name: "Fixture" }, publishedAt: at, timelineAt: at, category: "ai-models", tags: [], score: 80, selected: true, channel: "news", x: null,
};
const detail: SiteItemDetail = {
  ...item, x: null, originalTitle: null, links: { original: "https://example.org/report" }, discoveredAt: at,
  story: null, readingMode: "full", author: null, body: { zh: "<p>可核实的测试正文。</p>", original: "<p>A verifiable test body.</p>", zhKind: "original", complete: true },
  outline: [], relatedStories: [], topics: [], tagTopics: {}, daily: { key: "2026-10-04", lead: true }, indexable: true, googleNoindex: false, mentions: [], markdownAvailable: false, group: null, hasTranslation: false, bodyLanguage: "zh", language: "zh",
};
const citation = (): ReportCitation => ({
  itemId: item.id, title: item.title, summary: item.summary, sourceName: item.source.name, sourceUrl: detail.links.original,
  sourceIconUrl: null, firstParty: true, publishedAt: at, available: true,
});
const report = (kind: ReportKind): ReportDetail => ({
  kind, key: kind === "daily" ? "2026-10-04" : kind === "weekly" ? "2026-W40" : "2026-10", issueNumber: 12,
  title: "测试刊物", windowStart: at, windowEnd: at, generatedAt: at,
  lead: { title: "本期已验证的重要变化", leadParagraph: "本期的导读与依据。" }, leadItemId: item.id, overview: null,
  highlights: [citation()], sections: [{ label: "模型", summary: null, items: [citation()] }], flashes: [], cover: null,
  metrics: {}, readingMinutes: 4, prev: kind === "daily" ? "2026-10-03" : null, next: null, mentions: [],
});

test("every subscribe form posts the page locale", async () => {
  const root = new URL("../app/", import.meta.url);
  const onboarding = readFileSync(new URL("features/onboarding/Onboarding.tsx", root), "utf8");
  const cta = readFileSync(new URL("features/subscribe/SubscribeCta.tsx", root), "utf8");
  assert.match(onboarding, /const locale = useLocale\(\)/);
  assert.match(onboarding, /requestSubscribe\(email, locale, source\)/);
  assert.match(cta, /const locale = useLocale\(\)/);
  assert.match(cta, /requestSubscribe\(email, locale, source\)/);
  const view = readFileSync(new URL("features/subscribe/useSubscribeView.ts", root), "utf8");
  assert.match(view, /useLocation\(\)\.pathname/);
  assert.match(cta, /useLocation\(\)\.pathname/);
  assert.doesNotMatch(view, /useLocation\(\)\.key/);
  assert.doesNotMatch(cta, /useLocation\(\)\.key/);
  const bodies: unknown[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response("{}", { status: 202 });
  };
  try {
    assert.equal(await requestSubscribe("reader@example.com", "en", "concept"), null);
    assert.equal(await requestSubscribe("reader@example.com", "zh", "story_inline"), null);
  } finally {
    globalThis.fetch = original;
  }
  assert.deepEqual(bodies, [
    { email: "reader@example.com", language: "en", source: "concept" },
    { email: "reader@example.com", language: "zh", source: "story_inline" },
  ]);
});

test("a subscribe view is counted once per page view, and a failure reason stays a class", () => {
  assert.equal(claimSubscribeView("page-a", "daily_inline", "zh"), true);
  assert.equal(claimSubscribeView("page-a", "daily_inline", "zh"), false);
  assert.equal(claimSubscribeView("page-a", "daily_inline", "en"), true);
  assert.equal(claimSubscribeView("page-b", "daily_inline", "zh"), true);
  assert.equal(subscribeErrorReason(429, { retryAfter: 3600 }), "cap");
  assert.equal(subscribeErrorReason(503), "503");
});

let web: WebServer;
let latestFails = false;
let latestLead: string | null = null;
let dailyMissing = false;
const api = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://local");
  res.setHeader("Content-Type", "application/json");
  const send = (value: unknown) => res.end(JSON.stringify(value));
  if (url.pathname === "/api/site/stories/subscribe-story") return send({
    publicId: "subscribe-story", title: "事件标题", status: "active", reportCount: 0, sourceCount: 0,
    firstReportAt: at, latestAt: at, digest: "事件综述", digestUpdatedAt: null, summary: null, excerpt: null, latest: null,
    whyHot: { participants48h: 0, newParticipants6h: 0, recentReports24h: 0, observationComplete: true, rank: null, heat: null },
    developments: [], officialReports: [], timeline: [], roundups: [], heat: [], related: [], topics: [], latestReport: null, mentions: [],
  });
  if (url.pathname === "/api/site/meta") return send({ changelogVersion: null });
  if (url.pathname === `/api/site/items/${item.id}`) return send(detail);
  if (url.pathname === "/api/site/items/noindex-item") return send({ ...detail, id: "noindex-item", indexable: false });
  if (url.pathname === "/api/site/leaderboard/pricing") return send({
    run: { id: 1, key: "2026-10-04", generatedAt: at, fx: null },
    verifiedOn: "2026-10-04",
    featured: [],
    rows: [{
      model: { slug: "test-model", name: "Test Model", brand: "test", provider: "TestLab", releasedAt: "2026-10-01" },
      rank: 1,
      hasPage: false,
      price: { input: 1, output: 3, cached: null, currency: "USD", inputCny: 7, outputCny: 21, cachedCny: null, officialUrl: null, verifiedOn: "2026-10-04" },
      usd: { input: 1, output: 3, cached: null },
    }],
  });
  if (url.pathname === "/api/site/next-reads") return send({
    daily: { key: "2026-10-04", issueNumber: 12, title: "测试刊物", count: 2 },
    hot: [],
    essay: { path: "/essays/the-second-loop", title: url.searchParams.get("lang") === "zh" ? "第二闭环" : "The Second Loop" },
  });
  if (url.pathname === "/api/site/timeline") return send({ filters: { channel: "all", category: null, tag: null }, cards: [{ key: item.id, anchorAt: at, item, group: null }], nextCursor: null, dayCounts: { "2026-10-04": 1 } });
  if (url.pathname === "/api/site/reports/daily") return send({ kind: "daily", items: dailyMissing ? [] : [{ key: "2026-10-04", issueNumber: 12, title: "测试刊物", count: 2 }] });
  const match = /^\/api\/site\/reports\/(daily|weekly|monthly)\/(.+)$/.exec(url.pathname);
  if (match) {
    const r = report(match[1] as ReportKind);
    const index = [{ key: r.key, issueNumber: r.issueNumber, title: r.lead?.title ?? r.title, count: 2 }];
    if (match[2] === "latest-page" && latestFails) { res.statusCode = 503; return send({ code: "temporarily_unavailable" }); }
    if (match[2] === "latest-page" && latestLead) r.lead!.title = latestLead;
    if (match[2] === "latest-page") return send({ report: r, index });
    if (match[2]?.startsWith("navigation/")) return send({ items: index });
    if (match[2] === r.key) return send(r);
  }
  res.statusCode = 404;
  send({ code: "not_found" });
});

before(async () => { web = await startWebServer(api); });
after(async () => { await web?.stop(); });

async function page(path: string) {
  const response = await fetch(`${web.origin}${path}`);
  assert.equal(response.status, 200, web.logs());
  return { html: await response.text(), robots: response.headers.get("x-robots-tag") };
}

function ctaOf(html: string, source: string, place?: string) {
  const { document } = parseHTML(html);
  const cta = document.querySelector(`[data-subscribe-cta=${source}]${place ? `[data-subscribe-place=${place}]` : ":not([data-subscribe-place])"}`);
  assert.ok(cta, source);
  const input = cta.querySelector("input[type=email]");
  // React prints the DOM property name; browsers lowercase it to autocomplete when parsing HTML.
  assert.match(input?.outerHTML ?? "", /autocomplete="email"/i);
  assert.match(input?.className ?? "", /text-\[16px\]/);
  assert.equal(cta.querySelector("img"), null);
  assert.equal(document.querySelector("[data-subscribe-sticky]"), null);
  return cta;
}

test("a daily leads with its news and offers the form beside its list and after the issue; items offer item_inline and weekly does not", async () => {
  const daily = await page("/zh/daily");
  const { document } = parseHTML(daily.html);
  assert.equal(document.querySelector("h1#report-start")?.textContent, "本期已验证的重要变化");
  assert.match(document.querySelector("#today-title")?.textContent ?? "", /今天这 1 件事/);
  assert.equal(document.querySelectorAll("[data-subscribe-cta=daily_inline]").length, 2);
  assert.match(ctaOf(daily.html, "daily_inline", "aside").textContent ?? "", /每天早上，把这样一份日报发到你邮箱/);
  assert.equal(daily.html.indexOf("（本期完）") < daily.html.lastIndexOf('data-subscribe-cta="daily_inline"'), true);
  const dailyCta = ctaOf(daily.html, "daily_inline");
  assert.match(dailyCta.textContent ?? "", /明早 07:00 把这样一份日报发到你邮箱/);
  assert.equal(dailyCta.querySelector("a")?.getAttribute("href"), "/zh/daily/2026-10-03");
  assert.doesNotMatch(daily.html, /noindex/);

  const english = await page("/daily/2026-10-04");
  const englishCta = ctaOf(english.html, "daily_inline");
  assert.match(englishCta.textContent ?? "", /Tomorrow at 07:00, a briefing like this arrives in your inbox\./);
  assert.equal(englishCta.querySelector("a")?.getAttribute("href"), "/daily/2026-10-03");
  // A dated daily asks only Google not to index it, while other engines still index it.
  assert.match(english.html, /<meta name="robots" content="max-image-preview:large"\/>/);
  assert.match(english.html, /<meta name="googlebot" content="noindex"\/>/);

  const itemPage = await page(`/zh/items/${item.id}`);
  const itemCta = ctaOf(itemPage.html, "item_inline");
  assert.equal(itemCta.querySelector("a")?.getAttribute("href"), "/zh/daily");
  assert.ok(itemPage.html.indexOf('data-subscribe-cta="item_inline"') < itemPage.html.indexOf('id="next-reads"'));
  const itemDoc = parseHTML(itemPage.html).document;
  const issue = itemDoc.querySelector("[data-item-daily]");
  assert.equal(issue?.getAttribute("href"), "/zh/daily/2026-10-04");
  assert.match(issue?.textContent ?? "", /这条收录于/);
  const itemGuideLinks = [...itemDoc.querySelectorAll("[data-edition-guide] a")].map((a) => a.getAttribute("href"));
  assert.deepEqual(itemGuideLinks, ["/zh", "/zh/daily/2026-10-04", "/zh/chronicle", "/zh/essays/the-second-loop"]);

  const englishItem = await page(`/items/${item.id}`);
  assert.match(ctaOf(englishItem.html, "item_inline").textContent ?? "", /Catch every AI shift in one morning briefing/);
  assert.match(englishItem.html, /\/og\/items\/subscribe-cta-item\.png/);
  const enGuideLinks = [...parseHTML(englishItem.html).document.querySelectorAll("[data-edition-guide] a")].map((a) => a.getAttribute("href"));
  assert.deepEqual(enGuideLinks, ["/", "/daily/2026-10-04", "/chronicle", "/essays/the-second-loop"]);

  const noindexItem = await page("/items/noindex-item");
  const ldNode = JSON.parse(parseHTML(noindexItem.html).document.querySelector('script[type="application/ld+json"]')?.textContent ?? "[]") as Array<Record<string, unknown>>;
  const articleLd = ldNode.find((n) => n["@type"] === "NewsArticle");
  assert.deepEqual(articleLd?.image, [new URL("/og/site.png?lang=zh", web.origin).href]);

  const weekly = await page("/weekly");
  assert.doesNotMatch(weekly.html, /data-subscribe-cta/);
});


test("the front page leads with the latest daily's headline and opens the issue, else the day's top pick", async () => {
  const { document } = parseHTML((await page("/zh")).html);
  const lead = document.querySelector("[data-home-daily]");
  assert.equal(lead?.getAttribute("href"), "/zh/daily/2026-10-04");
  assert.match(lead?.textContent ?? "", /10月4日 AI 日报/);
  assert.match(lead?.textContent ?? "", /本期已验证的重要变化/);
  assert.match(lead?.textContent ?? "", /1 件事/);

  dailyMissing = true;
  try {
    const fallback = parseHTML((await page("/zh")).html).document;
    assert.equal(fallback.querySelector("[data-home-daily]"), null);
    assert.ok(fallback.querySelector(`a[data-home-lead][href="/zh/items/${item.id}"]`));
  } finally { dailyMissing = false; }
});

test("the front page tells its idea a different way on alternate days", async () => {
  const [one, next, third] = await Promise.all(["2026-10-03", "2026-10-04", "2026-10-05"].map(async (day) => (await page(`/zh?at=${day}`)).html));
  assert.match(one, /火是体外胃，硅是体外脑/);
  assert.doesNotMatch(one, /两百万年驯火，今天驯硅/);
  assert.match(next, /两百万年驯火，今天驯硅/);
  assert.doesNotMatch(next, /火是体外胃，硅是体外脑/);
  assert.match(third, /火是体外胃，硅是体外脑/);
});

test("confirmation only reports the backend's first transition with its source and language", async () => {
  const original = globalThis.fetch;
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { value: {}, configurable: true });
  const events: unknown[] = [];
  let first = true;
  globalThis.fetch = async (url, init) => {
    if (url === "/api/site/events") {
      events.push(JSON.parse(String(init?.body)));
      return new Response(null, { status: 204 });
    }
    return Response.json({ ok: true, first, language: "zh", source: "concept" });
  };
  try {
    await requestConfirm("token");
    first = false;
    await requestConfirm("token");
    assert.deepEqual(events, [{ event: "subscribe_confirmed", target: "concept:zh" }]);
  } finally {
    globalThis.fetch = original;
    if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("concept, manifesto, and pricing pages embed the inline subscribe form and keep the page language", async () => {
  for (const prefix of ["", "/zh"]) {
    const { html } = await page(`${prefix}/what-is-eacc`);
    const cta = ctaOf(html, "concept");
    assert.equal(cta.querySelector("a")?.getAttribute("href"), `${prefix}/daily/2026-10-04`);
    assert.match(cta.textContent ?? "", prefix ? /每天跟进 e\/acc 与前沿 AI 进展/ : /Follow e\/acc and frontier AI, every morning/);

    const manifesto = await page(`${prefix}/manifesto`);
    const manifestoCta = ctaOf(manifesto.html, "concept");
    assert.equal(manifestoCta.querySelector("a")?.getAttribute("href"), `${prefix}/daily`);

    const pricing = await page(`${prefix}/pricing`);
    const pricingCta = ctaOf(pricing.html, "leaderboard_inline");
    assert.equal(pricingCta.querySelector("a")?.getAttribute("href"), `${prefix}/daily`);
    assert.match(pricingCta.textContent ?? "", prefix ? /模型降价与榜单变动，第一时间收到简报/ : /Track model price cuts and leaderboard shifts daily/);
  }
});


test("requestConfirm and requestSubscribe distinguish caller abort from network errors and retry once on transient network throw", async () => {
  const original = globalThis.fetch;
  try {
    // Caller abort (e.g. Back navigation mid-confirm) returns aborted: true without retrying.
    let calls = 0;
    const ac = new AbortController();
    globalThis.fetch = async () => {
      calls++;
      ac.abort();
      throw new DOMException("Aborted", "AbortError");
    };
    const aborted = await requestConfirm("tok", { signal: ac.signal });
    assert.equal("reason" in aborted && aborted.aborted, true);
    assert.equal(calls, 1);

    // Transient network throw retries once automatically and succeeds on second attempt.
    let confirmCalls = 0;
    globalThis.fetch = async () => {
      confirmCalls++;
      if (confirmCalls === 1) throw new TypeError("Failed to fetch");
      return Response.json({ ok: true, first: false, language: "zh", source: "subscribe_page" });
    };
    const recovered = await requestConfirm("tok");
    assert.equal("ok" in recovered && recovered.ok, true);
    assert.equal(confirmCalls, 2);

    let subCalls = 0;
    globalThis.fetch = async () => {
      subCalls++;
      if (subCalls === 1) throw new TypeError("Failed to fetch");
      return new Response("{}", { status: 202 });
    };
    assert.equal(await requestSubscribe("reader@example.com", "zh", "subscribe_page"), null);
    assert.equal(subCalls, 2);
  } finally {
    globalThis.fetch = original;
  }
});

test("story pages offer the daily subscription in the desktop aside and after the timeline with NextReads promoted", async () => {
  for (const prefix of ["", "/zh"]) {
    const { html } = await page(`${prefix}/story/subscribe-story`);
    const { document } = parseHTML(html);
    assert.equal(document.querySelectorAll("[data-subscribe-cta=story_inline]").length, 2);
    const asideCta = ctaOf(html, "story_inline", "aside");
    assert.equal(asideCta.querySelector("input[type=email]")?.getAttribute("id"), "subscribe-email-story_inline-aside");
    const cta = ctaOf(html, "story_inline");
    assert.equal(cta.querySelector("input[type=email]")?.getAttribute("id"), "subscribe-email-story_inline");
    assert.equal(cta.querySelector("a")?.getAttribute("href"), `${prefix}/daily`);
    const ids = [...document.querySelectorAll("[id]")].map((el) => el.getAttribute("id"));
    assert.equal(new Set(ids).size, ids.length, "no duplicate HTML ids on story page");
    assert.ok(html.includes('id="event-reports"'));
    assert.ok(html.includes('id="next-reads"'));
    assert.ok(html.indexOf('id="next-reads"') < html.indexOf('id="event-reports"'), "NextReads is promoted above the timeline");
    assert.ok(html.indexOf('id="event-reports"') < html.indexOf('data-subscribe-cta="story_inline"'));
    const storyGuideLinks = [...document.querySelectorAll("[data-edition-guide] a")].map((a) => a.getAttribute("href"));
    assert.deepEqual(storyGuideLinks, [prefix || "/", `${prefix}/daily/2026-10-04`, `${prefix}/chronicle`, `${prefix}/essays/the-second-loop`]);
  }
});

test("confirmed page delivers the confirmed language's daily and tolerates a missing issue", async () => {
  const browser = await chromium.launch({ channel: "chromium" });
  try {
    const tab = await browser.newPage();
    let available = true;
    const languages: string[] = [];
    await tab.route("**/api/site/newsletter/confirm", (route) => route.fulfill({ json: { ok: true, first: false, language: "zh", source: "concept" } }));
    await tab.route("**/api/site/reports/daily/latest-page?*", (route) => {
      languages.push(new URL(route.request().url()).searchParams.get("lang")!);
      return route.fulfill({ json: { report: available ? { ...report("daily"), highlights: Array.from({ length: 5 }, () => citation()) } : null, index: [] } });
    });
    // The letter links the confirmation page in the requested language (confirmUrl), so the page locale matches.
    await tab.goto(`${web.origin}/zh/subscribe?token=test`);
    await tab.locator('a[href="/zh/daily/2026-10-04"]').waitFor();
    assert.equal(await tab.locator('[role="status"] li').count(), 3);
    assert.equal(await tab.locator('[role="status"]').getByText("本期已验证的重要变化").count(), 1);
    available = false;
    await tab.reload();
    await tab.locator('[role="status"] a[href="/zh/daily"]').waitFor();
    assert.equal(await tab.locator('[role="status"] li').count(), 0);
    assert.ok(languages.length >= 2 && languages.every((language) => language === "zh"));
  } finally { await browser.close(); }
});


test("subscribe from parameters accept only the source whitelist", () => {
  for (const source of SUBSCRIBE_SOURCES) assert.equal(subscribeSource(source), source);
  for (const value of [null, undefined, "", "private@example.org", "CONCEPT", {}, ["concept"]]) assert.equal(subscribeSource(value), null);
});

test("subscription page shows a deduplicated real issue and an explicit language before signup", async () => {
  for (const prefix of ["", "/zh"]) {
    const { document } = parseHTML((await page(`${prefix}/subscribe?from=concept`)).html);
    assert.ok(document.querySelector('a[href="'+prefix+'/daily/2026-10-04"]'));
    assert.equal(document.querySelectorAll('section[aria-labelledby="sample-title"] li').length, 1);
    assert.ok(document.querySelector('[data-subscribe-page-form] button[type=submit]')?.textContent?.includes(prefix ? "免费订阅日报" : "Subscribe for free"));
    assert.ok(document.querySelector(`a[href="${prefix ? '' : '/zh'}/subscribe?from=concept"]`));
    assert.equal(document.querySelector('video'), null);
  }
});

test("the subscription form still renders when the sample issue cannot be read", async () => {
  latestFails = true;
  try {
    const { document } = parseHTML((await page("/zh/subscribe")).html);
    assert.ok(document.querySelector("[data-subscribe-page-form] #subscribe-page-email"));
  } finally { latestFails = false; }
});

test("a long headline in the sample letter leaves the sign-up whole on a phone", async () => {
  latestLead = "A day whose lead headline runs far longer than any phone is wide, as the letter's one-line subject";
  const browser = await chromium.launch({ channel: "chromium" });
  try {
    const tab = await browser.newPage({ viewport: { width: 360, height: 800 } });
    await tab.goto(`${web.origin}/subscribe`);
    await expect(tab.getByText(latestLead).first()).toBeAttached();
    await expect(tab.locator("[data-subscribe-page-form] button[type=submit]")).toBeInViewport({ ratio: 1 });
  } finally { latestLead = null; await browser.close(); }
});

test("subscription page submits the selected language and preserves attribution, with visible errors and confirmation instructions", async () => {
  const browser = await chromium.launch({ channel: "chromium" });
  try {
    for (const prefix of ["", "/zh"]) {
      const tab = await browser.newPage();
      await tab.route("**/api/site/engagement", (route) => route.fulfill({ status: 204 }));
      const bodies: unknown[] = [];
      await tab.route("**/api/site/newsletter/subscribe", (route) => {
        bodies.push(route.request().postDataJSON());
        return route.fulfill(bodies.length === 1 ? { status: 503, json: { detail: "暂时无法完成，请稍后再试。" } } : { status: 202, json: { ok: true } });
      });
      await tab.goto(`${web.origin}${prefix}/subscribe?from=concept`);
      await tab.locator('#subscribe-page-email').fill('reader@example.com');
      await tab.locator('[data-subscribe-page-form] button[type=submit]').click();
      await tab.locator('[data-subscribe-page-form] [role=alert]').waitFor();
      await tab.locator('[data-subscribe-page-form] button[type=submit]').click();
      await tab.locator('[data-subscribe-page-form] [role=status]').waitFor();
      assert.deepEqual(bodies, Array(2).fill({ email: 'reader@example.com', language: prefix ? 'zh' : 'en', source: 'concept' }));
      const statusText = await tab.locator('[data-subscribe-page-form] [role=status]').innerText();
      assert.match(statusText, /reader@example\.com/);
      assert.match(statusText, /daily@e-acc\.ai/);
      assert.match(statusText, /e\/acc/);
      assert.match(statusText, prefix ? /推广.*垃圾邮件/ : /Promotions.*Spam/);
      assert.equal(await tab.locator('[data-subscribe-page-form] [data-subscribe-resend]').count(), 1);
      await tab.close();
    }
  } finally { await browser.close(); }
});
