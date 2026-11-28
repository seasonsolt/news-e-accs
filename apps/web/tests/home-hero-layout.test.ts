import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, expect, type Browser } from "@playwright/test";
import type { ReportDetail } from "@aihot/contracts/site";
import { chronicle } from "./chrono-fixture.ts";
import { fakeApi, feedItem, startWebServer, visit, type WebServer } from "./web-server.ts";

const date = "2026-11-28";
const titles = {
  en: "Collaborative agents help researchers verify complex discoveries and turn their findings into reliable everyday tools",
  zh: "协作智能体帮助研究团队验证复杂发现，并把研究结果转化为日常工作中可以可靠使用的工具",
};
const api = fakeApi((url) => {
  const language = url.searchParams.get("lang") === "en" ? "en" : "zh";
  if (url.pathname === "/api/site/chronicle") return chronicle;
  if (url.pathname === "/api/site/indices/cost-of-intelligence") return {
    tiers: [{ reference: "GPT-4", ratio: 713, halvingMonths: 3.8, points: [{ date: "2023-03-01" }] }],
  };
  if (url.pathname === "/api/site/timeline") return {
    filters: { channel: "all", category: null, tag: null, topic: null, at: null },
    cards: [{ key: "first-home-news", anchorAt: `${date}T08:00:00Z`, group: null, item: feedItem({ id: "first-home-news", title: language === "en" ? "The first news report" : "第一条精选报道" }) }],
    nextCursor: null, dayCounts: { [date]: 1 },
  };
  if (url.pathname === "/api/site/essays") return {
    essays: Array.from({ length: 3 }, (_, index) => ({
      slug: `home-layout-${index}`, path: `/essays/home-layout-${index}`,
      title: language === "en" ? "How people and machines learn to work together" : "人与机器如何逐步学会共同工作",
      dek: language === "en" ? "A longer introduction about useful intelligence, institutions, and the limits that still need human judgment." : "一段更长的导读，讨论有用的智能、制度与那些仍然需要人工判断的现实边界。",
      publishedAt: `${date}T08:00:00Z`,
      cover: { src: "/media/art/daily-editions/signal-garden-800.webp", width: 800, height: 267, alt: "" },
    })),
  };
  if (url.pathname === "/api/site/reports/daily") return { items: [{ key: date }] };
  if (url.pathname === `/api/site/reports/daily/${date}`) return {
    kind: "daily", key: date, title: titles[language], issueNumber: 1,
    windowStart: `${date}T00:00:00Z`, windowEnd: `${date}T08:00:00Z`, generatedAt: `${date}T08:00:00Z`,
    lead: { title: titles[language], leadParagraph: "Fixture" }, leadItemId: null,
    overview: null, highlights: [], sections: [], flashes: [], cover: null, metrics: {}, readingMinutes: 4,
    prev: null, next: null, mentions: [],
  } satisfies ReportDetail;
});

let web: WebServer;
let browser: Browser;
before(async () => {
  web = await startWebServer(api);
  browser = await chromium.launch({ channel: "chromium" });
});
after(async () => { await browser?.close(); await web?.stop(); });

test("the home introduction stays compact with long daily headlines, essays and the timeline in either edition", async () => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1920, height: 1200 }, { width: 390, height: 844 }]) {
    for (const language of ["en", "zh"] as const) {
      const page = await browser.newPage({ viewport, deviceScaleFactor: viewport.width === 1920 ? 2 : viewport.width === 390 ? 3 : 1, reducedMotion: "reduce" });
      try {
        await visit(page, web.origin + (language === "zh" ? "/zh" : "/"));
        await page.evaluate(() => document.fonts.ready);
        await expect(page.locator(".home-lead-title")).toHaveText(titles[language]);
        await expect(page.locator(".home-hero-links a")).toHaveCount(2);
        await expect(page.locator(".now-axis-track")).toBeVisible();
        await expect(page.locator(".now-reading")).toBeVisible();
        await expect(page.locator("#home-essays-title")).toBeVisible();
        const layout = await page.evaluate(() => {
          const hero = document.querySelector(".home-hero")!.getBoundingClientRect();
          const firstNews = document.querySelector('[data-card-key="first-home-news"]')!.getBoundingClientRect();
          const controls = document.querySelector(".home-hero-links")!.getBoundingClientRect();
          const lead = document.querySelector(".home-lead")!.getBoundingClientRect();
          const clipped = [...document.querySelectorAll<HTMLElement>(".home-hero-title,.home-lead-title,.home-hero-links a,.now-axis-track,.now-reading")].filter((element) => {
            const box = element.getBoundingClientRect();
            return box.top < hero.top - 1 || box.bottom > hero.bottom + 1 || element.scrollWidth > element.clientWidth + 1;
          }).map((element) => element.className);
          const touchTargets = [...document.querySelectorAll(".home-hero-links a")].map((element) => element.getBoundingClientRect().height);
          return { heroHeight: hero.height, newsTop: firstNews.top, leadGap: lead.top - controls.bottom, touchTargets, width: document.documentElement.scrollWidth, clipped };
        });
        assert.ok(layout.heroHeight < 600, `${language} at ${viewport.width}px leaves space for the feed`);
        if (viewport.width > 960) assert.ok(layout.newsTop < viewport.height, `${language} brings the first news into the desktop viewport`);
        else assert.ok(layout.leadGap <= 18, `${language} puts the daily directly after the phone's controls`);
        assert.ok(layout.touchTargets.every((height) => height >= 44), "touch controls keep a 44px target");
        assert.ok(layout.width <= viewport.width);
        assert.deepEqual(layout.clipped, []);
        // Longer daily/essay text grows naturally on phones, and the feed remains directly scrollable.
        const firstNews = page.locator('[data-card-key="first-home-news"]');
        await firstNews.scrollIntoViewIfNeeded();
        await expect(firstNews).toBeInViewport();
      } finally { await page.close(); }
    }
  }
});
