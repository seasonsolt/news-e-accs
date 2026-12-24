import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, expect, type Browser } from "@playwright/test";
import type { ReportDetail, TimelineCard } from "@aihot/contracts/site";
import { isDaylight, restHours } from "../app/features/sky/sky.ts";
import { isChristmasDay } from "../app/lib/season.ts";
import { heroSky, leadCard } from "../app/features/home/stations.ts";
import { fakeApi, feedItem, startWebServer, visit, type WebServer } from "./web-server.ts";

const date = "2026-11-28";
const titles = {
  en: "Collaborative agents help researchers verify complex discoveries and turn their findings into reliable everyday tools",
  zh: "协作智能体帮助研究团队验证复杂发现，并把研究结果转化为日常工作中可以可靠使用的工具",
};
const card = (id: string, utc: string, sources: number, score: number, title: string): TimelineCard => ({
  key: id, anchorAt: `${date}T${utc}.000Z`, item: feedItem({ id, title, score }),
  group: sources > 1 ? { factId: id, additionalSourceCount: sources - 1, reportCount: sources } : null,
});
const api = fakeApi((url) => {
  const language = url.searchParams.get("lang") === "en" ? "en" : "zh";
  if (url.pathname === "/api/site/indices/cost-of-intelligence") return {
    tiers: [{ reference: "GPT-4", ratio: 713, halvingMonths: 3.8, points: [{ date: "2023-03-01" }] }],
  };
  if (url.pathname === "/api/site/timeline") return {
    filters: { channel: "all", category: null, tag: null, topic: null, at: null },
    cards: [
      card("noon", "04:00:00", 1, 80, language === "en" ? "The first news report" : "第一条精选报道"),
      card("dawn", "00:00:00", 4, 90, titles[language]),
    ],
    nextCursor: null, dayCounts: { [date]: 2 },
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

test("the opening field picks the day's weightiest lead for wind and snaps out of half-light", () => {
  const cards = [
    card("a", "15:00:00", 1, 70, "a"),
    card("c", "13:00:00", 3, 60, "c"),
    card("f", "05:00:00", 6, 50, "f"),
  ];
  assert.equal(leadCard(cards)?.key, "f");
  const now = Date.parse(`${date}T11:15:00Z`); // 19:15 Beijing (half-light dusk)
  const sky = heroSky(cards, now);
  assert.equal(sky.wind, 6);
  assert.equal(isDaylight(sky.hours), false);
  assert.equal(heroSky([], now).wind, 1);
});

test("a stop at half light takes the nearer sky its words can be read against", () => {
  for (const [hour, rest, daylight] of [[4.8, 4.5, false], [5.2, 5.5, true], [19, 18.7, true], [19.5, 19.8, false], [12, 12, true], [0.2, 0.2, false]] as const) {
    assert.ok(Math.abs(restHours(48 + hour) - 48 - rest) < 1e-6, `${hour}`);
    assert.equal(isDaylight(restHours(hour)), daylight, `${hour}`);
  }
});

test("Christmas edition window activates strictly on Dec 24–27 Beijing dates", () => {
  for (const day of ["2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"]) assert.equal(isChristmasDay(day), true, day);
  for (const day of ["2026-12-23", "2026-12-28", "2026-11-28", null, undefined, ""]) assert.equal(isChristmasDay(day), false, String(day));
});

test("the front page fits in one opening screen and leads directly into picks and essays without overflow", async () => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 700 }, { width: 390, height: 844 }]) {
    for (const language of ["en", "zh"] as const) {
      const page = await browser.newPage({ viewport, reducedMotion: "reduce" });
      try {
        // No WebGL: the opening field keeps its painted sky and ordinary server-rendered words.
        await page.addInitScript(() => { HTMLCanvasElement.prototype.getContext = () => null; });
        await visit(page, web.origin + (language === "zh" ? "/zh" : "/"));
        await page.evaluate(() => document.fonts.ready);
        await expect(page.locator("h1")).toHaveCount(1);
        await expect(page.locator("[data-home-daily]")).toContainText(titles[language]);
        await expect(page.locator('.home-field a[href$="/index/cost-of-intelligence"]')).toContainText("713");
        await expect(page.locator("#home-essays-title")).toBeAttached();
        await expect(page.locator('[data-subscribe-cta="home_button"]')).toBeAttached();
        await expect(page.locator('[data-card-key="noon"]')).toBeAttached();
        const layout = await page.evaluate(() => {
          const hero = document.querySelector<HTMLElement>(".home-field")!;
          const picks = document.querySelector<HTMLElement>('section[aria-labelledby="home-picks-title"]')!;
          return {
            width: document.documentElement.scrollWidth,
            heroHeight: hero.getBoundingClientRect().height,
            picksTop: picks.getBoundingClientRect().top + window.scrollY,
          };
        });
        assert.ok(layout.width <= viewport.width, `${language} at ${viewport.width}px`);
        assert.ok(layout.heroHeight <= viewport.height * 1.15, `${language} at ${viewport.width}px hero stays single-screen (${layout.heroHeight}px)`);
        assert.ok(layout.picksTop <= viewport.height * 1.35, `${language} at ${viewport.width}px picks appear immediately after the opening screen`);
      } finally { await page.close(); }
    }
  }
});
