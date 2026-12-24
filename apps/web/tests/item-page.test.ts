import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, expect, type Browser } from "@playwright/test";
import { headlineRuns } from "../app/features/item/headline.ts";
import { lightStrip, pageLight, windowStrip } from "../app/features/sky/light.ts";
import { fakeApi, itemDetail, startWebServer, visit, type WebServer } from "./web-server.ts";

const night = itemDetail({ id: "night", title: "深夜的新闻", timelineAt: "2026-12-21T20:29:00.000Z", publishedAt: "2026-12-21T08:00:00.000Z",
  group: { factId: "f1", additionalSourceCount: 1, reportCount: 2 } });
const noon = itemDetail({ id: "noon", title: "正午的新闻", timelineAt: "2026-12-21T04:00:00.000Z", publishedAt: "2026-12-21T04:00:00.000Z" });
const report = (id: string, title: string, timelineAt: string) => ({ id, title, timelineAt, source: { name: `来源 ${id}` }, originalUrl: `https://example.org/${id}` });
const api = fakeApi((url) => {
  if (url.pathname === "/api/site/items/night") return night;
  if (url.pathname === "/api/site/items/noon") return noon;
  if (url.pathname === "/api/site/items/night/earlier") return { item: { id: noon.id, title: noon.title, timelineAt: noon.timelineAt } };
  if (url.pathname === "/api/site/groups/f1/reports") return { factId: "f1", reports: [report("later", "后来的报道", "2026-12-21T22:29:00.000Z"), report("night", night.title, night.timelineAt)] };
});
let web: WebServer;
let browser: Browser;
before(async () => { web = await startWebServer(api); browser = await chromium.launch({ channel: "chromium" }); });
after(async () => { await browser?.close(); await web?.stop(); });

test("a story is read under the light of its Beijing hour", () => {
  const at = (hour: string) => `2026-12-22T${hour}:00+08:00`;
  const hours = ["00:10", "04:59", "05:00", "07:30", "12:00", "16:00", "18:30", "19:15", "23:30"];
  assert.deepEqual(hours.map((h) => pageLight(at(h))), ["night", "night", "dawn", "day", "day", "gold", "dusk", "evening", "night"]);
  const { places, gradient } = lightStrip([at("05:00"), at("11:00"), at("17:00")]);
  assert.deepEqual(places, [2, 50, 98]);
  assert.doesNotMatch(gradient, /NaN/);
  assert.deepEqual(lightStrip([at("05:00"), at("05:00")]).places, [2, 2], "reports of the same minute share a place");
  const daily = windowStrip("2026-12-21T07:00:00+08:00", "2026-12-22T07:00:00+08:00", ["2026-12-21T07:00:00+08:00", "2026-12-21T19:00:00+08:00", "2026-12-22T07:00:00+08:00"]);
  assert.deepEqual(daily.places, [2, 50, 98]);
  assert.doesNotMatch(daily.gradient, /NaN/);
});

test("a headline breaks between words, never inside a version, an amount or before a comma", () => {
  for (const title of ["OpenAI 推出 GPT-6.2 Cyber，并扩大《网络安全》模型的访问权限", "Etched raises $1.5B for Opus 5.6-class chips"]) {
    const runs = headlineRuns(title);
    assert.equal(runs.join(""), title);
    assert.ok(runs.every((run) => /^[\p{L}\p{N}\p{Sc}《]/u.test(run)), runs.join("|"));
    assert.ok(runs.length > 4);
  }
  assert.ok(headlineRuns("OpenAI 推出 GPT-6.2").includes("GPT-6.2"));
  assert.ok(headlineRuns("raises $1.5B now").includes("$1.5B "));
});

test("the page leads back to the news before it, and is whole when that is unknown", async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce", colorScheme: "light" });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await visit(page, `${web.origin}/zh/items/night`);
    await expect(page.getByRole("heading", { level: 1, name: night.title })).toBeVisible();
    await expect(page.locator("time").first()).toHaveText("2026年12月22日 04:29");
    await expect(page.getByText("原文发布于 2026年12月21日")).toBeVisible();
    assert.equal(await page.locator("canvas").count(), 0, "with reduced motion the wheat stands still");
    await expect(page.locator("ol").getByRole("listitem").filter({ hasText: "来源" })).toHaveText([/来源 night/, /来源 later/]);
    await page.getByRole("link", { name: /再往前/ }).click();
    await expect(page).toHaveURL(`${web.origin}/zh/items/noon`);
    await expect(page.getByRole("heading", { level: 1, name: noon.title })).toBeVisible();
    await expect(page.getByRole("link", { name: /再往前/ })).toHaveCount(0);
    // Its way back is in the sky, then in the bar once the sky has gone.
    const back = page.getByRole("button", { name: "返回", exact: true });
    await expect(back).toHaveCount(1);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(back).toHaveCount(2);
    await back.last().click();
    await expect(page).toHaveURL(`${web.origin}/zh/items/night`);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});
