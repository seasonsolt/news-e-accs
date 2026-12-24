// Failure mode: WeChat's in-app browser cannot save downloads, so the article offers "复制 Markdown" there
// instead; it copied with the async clipboard, which that browser does not have, and always failed.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { chromium, expect, webkit } from "@playwright/test";
import { fakeApi, itemDetail, startWebServer, visit, type WebServer } from "./web-server.ts";

const markdown = "# 复制检查\n\n固定正文";

test("article actions support keyboard navigation and return focus on Escape", async () => {
  const api = fakeApi((url, res) => {
    if (url.pathname === "/api/site/items/keyboard-menu") return itemDetail({ id: "keyboard-menu", title: "键盘菜单检查" });
    if (url.pathname === "/items/keyboard-menu/markdown") {
      res.setHeader("Content-Type", "text/markdown; charset=utf-8");
      return res.end(markdown);
    }
  });
  const browser = await chromium.launch({ channel: "chromium" });
  let web: WebServer | undefined;
  try {
    web = await startWebServer(api);
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
    await visit(page, web.origin + "/zh/items/keyboard-menu");
    const trigger = page.getByRole("button", { name: "更多操作", exact: true }).filter({ visible: true });
    const first = page.getByRole("menuitem", { name: "分享链接", exact: true });
    const second = page.getByRole("menuitem", { name: "生成分享海报", exact: true });
    const last = page.getByRole("menuitem", { name: "导出 Markdown", exact: true });
    await trigger.press("Enter");
    await expect(first).toBeFocused();
    await first.press("ArrowDown");
    await expect(second).toBeFocused();
    await second.press("End");
    await expect(last).toBeFocused();
    await last.press("ArrowDown");
    await expect(first).toBeFocused();
    await first.press("ArrowUp");
    await expect(last).toBeFocused();
    await last.press("Home");
    await expect(first).toBeFocused();
    await first.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await trigger.press("ArrowUp");
    await expect(last).toBeFocused();
    await last.press("Shift+Tab");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await trigger.press("Space");
    await expect(first).toBeFocused();
    await first.press("Tab");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(trigger).not.toBeFocused();
    await trigger.click();
    await expect(first).toBeFocused();
    await page.getByRole("heading", { name: "键盘菜单检查", exact: true }).click();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await trigger.press("ArrowDown");
    await expect(first).toBeFocused();
    await first.press("ArrowUp");
    await expect(last).toBeFocused();
    const download = page.waitForEvent("download");
    await last.press("Enter");
    assert.equal(await readFile((await (await download).path())!, "utf8"), markdown);
    await expect(trigger).toBeFocused();
    await trigger.press("Enter");
    await first.press("ArrowDown");
    await second.press("Enter");
    const poster = page.getByRole("dialog", { name: "分享海报", exact: true });
    await expect(poster).toBeVisible();
    await poster.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(poster).toHaveCount(0);
    await expect(trigger).toBeFocused();
  } finally {
    await browser.close();
    await web?.stop();
  }
});

// Safari does not focus a button when it is pressed, so pressing the open menu's trigger takes focus to nothing.
test("in Safari, pressing the trigger of an open menu closes it", async () => {
  const api = fakeApi((url) => {
    if (url.pathname === "/api/site/items/safari-menu") return itemDetail({ id: "safari-menu", title: "菜单检查" });
  });
  const browser = await webkit.launch();
  let web: WebServer | undefined;
  try {
    web = await startWebServer(api);
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
    await visit(page, web.origin + "/zh/items/safari-menu");
    const trigger = page.getByRole("button", { name: "更多操作", exact: true }).filter({ visible: true });
    await trigger.click();
    await expect(page.getByRole("menuitem", { name: "分享链接", exact: true })).toBeFocused();
    await trigger.click();
    await expect(page.getByRole("menu")).toHaveCount(0);
  } finally {
    await browser.close();
    await web?.stop();
  }
});

test("in WeChat, 复制 Markdown copies the article without the async clipboard", async () => {
  const api = fakeApi((url, res) => {
    if (url.pathname === "/api/site/items/wechat-copy") return itemDetail({ id: "wechat-copy", title: "复制检查" });
    if (url.pathname === "/items/wechat-copy/markdown") {
      res.setHeader("Content-Type", "text/markdown; charset=utf-8");
      return res.end(markdown);
    }
  });
  const browser = await chromium.launch({ channel: "chromium" });
  let web: WebServer | undefined;
  try {
    web = await startWebServer(api);
    const context = await browser.newContext({
      viewport: { width: 1366, height: 900 },
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.50",
    });
    // As in WeChat: no async clipboard; a selection copy works, and what it copied is kept for the test.
    await context.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "clipboard", { get: () => undefined });
      document.execCommand = (command: string) => {
        if (command !== "copy") return false;
        (window as { copied?: string }).copied = (document.activeElement as HTMLTextAreaElement | null)?.value;
        return true;
      };
    });
    const page = await context.newPage();
    await visit(page, web.origin + "/zh/items/wechat-copy");
    await page.getByRole("button", { name: "更多操作" }).filter({ visible: true }).click();
    await page.getByRole("menuitem", { name: "复制 Markdown" }).click();
    await expect(page.getByRole("status")).toHaveText("Markdown 已复制");
    assert.equal(await page.evaluate(() => (window as { copied?: string }).copied), markdown);
  } finally {
    await browser.close();
    await web?.stop();
  }
});

test("summary-only item page renders its figures, benchmark bars, spec table, official figures, and clickable links", async () => {
  const api = fakeApi((url) => {
    if (url.pathname === "/api/site/items/brief-demo") return itemDetail({
      id: "brief-demo",
      title: "DeepSeek 发布 V4.1-Flash",
      summary: "并行工具调用缩短端到端耗时。",
      body: null,
      story: {
        publicId: "2b383cd4-6727-431c-be7d-b5329b1e2032",
        title: "DeepSeek 发布 V4.1-Flash",
        digest: "支持本地运行 `ollama run deepseek-v4.1-flash`，详见 https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1214 。",
        brief: {
          metrics: [
            { label: "参数 / 权重", value: "763B / 510GB", detail: "MIT 开源" },
            { label: "OSWorld", value: "83.3", detail: "领先 GPT-6.2 Sol" },
          ],
          benchmarks: [
            {
              name: "OSWorld",
              unit: "%",
              scaleMax: 100,
              entries: [
                { model: "DeepSeek-V4.1-Flash-1214", value: 83.3, highlight: true },
                { model: "GPT-6.2 Sol", value: 75.5 },
              ],
            },
            {
              name: "研究级数学",
              unit: "%",
              scaleMax: 100,
              entries: [
                { model: "DeepSeek-V4.1-Flash-1214", value: 65.7, highlight: true },
                { model: "GPT-6.2 Sol", value: 86.2 },
              ],
            },
          ],
          table: {
            title: "规格与部署",
            columns: ["项目", "说明"],
            rows: [
              ["本地命令", "`ollama run deepseek-v4.1-flash`"],
              ["权重地址", "https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1214"],
            ],
          },
        },
      },
      factMedia: {
        sourceName: "DeepSeek · X",
        itemId: "zg286qzwc4giak1a2wupx3w9f",
        postUrl: "https://x.com/deepseek_ai/status/1",
        items: [{ kind: "image", url: "/media/art/daily-editions/signal-garden-800.webp", width: 800, height: 267, alt: "官方基准表", poster: null }],
      },
    });
  });
  const browser = await chromium.launch({ channel: "chromium" });
  let web: WebServer | undefined;
  try {
    web = await startWebServer(api);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await visit(page, web.origin + "/zh/items/brief-demo");
    await expect(page.getByText("763B / 510GB")).toBeVisible();
    for (const name of ["OSWorld", "研究级数学"]) await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: "GPT-6.2 Sol" })).toHaveText(["GPT-6.2 Sol75.5%", "GPT-6.2 Sol86.2%"]);
    await expect(page.getByRole("table")).toHaveCount(1);
    await expect(page.getByRole("heading", { name: "官方图表" })).toBeVisible();
    await expect(page.locator("code", { hasText: "ollama run deepseek-v4.1-flash" }).first()).toBeVisible();
    await expect(page.locator('a[href="https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1214"]').first()).toBeVisible();
  } finally {
    await browser.close();
    await web?.stop();
  }
});
