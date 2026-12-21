import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { chromium, expect, type Browser } from "@playwright/test";
import type { AdminFeedbackRow } from "@aihot/contracts/admin";
import { startWebServer, visit, type WebServer } from "./web-server.ts";

let web: WebServer;
let browser: Browser;
let rows: AdminFeedbackRow[] = [];
let seenRequests: number[][] = [];

function feedbackRow(id: number, content: string, overrides: Partial<AdminFeedbackRow> = {}): AdminFeedbackRow {
  const ts = `2026-12-20T0${id}:00:00.000Z` as AdminFeedbackRow["created_at"];
  return {
    id, content, email: null, page_url: "https://e-acc.ai/", screenshot: null, source_hash: `src-${id}`,
    status: "new", kind: null, idea: null, note: null, forwarded_at: null, forward_error: "pending",
    seen_at: null, created_at: ts, updated_at: ts, banned: false, email_banned: false, from_source: 1,
    ...overrides,
  };
}

const api = createServer(async (req, res) => {
  const url = new URL(req.url!, "http://api.local");
  res.setHeader("Content-Type", "application/json");
  if (url.pathname === "/api/site/meta") return res.end(JSON.stringify({ changelogVersion: null }));
  if (url.pathname === "/api/admin/me") return res.end(JSON.stringify({ name: "反馈检查", csrf: "fixture", dev: true }));
  if (url.pathname === "/api/admin/nav-counts") {
    return res.end(JSON.stringify({ feedback: rows.filter((r) => r.status === "new" && !r.seen_at).length }));
  }
  if (url.pathname === "/api/admin/sources") {
    return res.end(JSON.stringify({ page: 1, rows: [], totals: { total: 0, enabled: 0, failing: 0, degraded: 0 }, useLabels: {} }));
  }
  if (url.pathname === "/api/admin/feedback") {
    const counts: Record<string, number> = {};
    for (const r of rows) counts[r.status] = (counts[r.status] ?? 0) + 1;
    return res.end(JSON.stringify({ page: 1, rows, counts, kinds: {}, ideas: [], bans: [] }));
  }
  if (url.pathname === "/api/admin/feedback/seen" && req.method === "POST") {
    if (req.headers["x-csrf-token"] !== "fixture") { res.statusCode = 403; return res.end(JSON.stringify({ detail: "csrf" })); }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const ids = (JSON.parse(Buffer.concat(chunks).toString("utf8")) as { ids: number[] }).ids;
    seenRequests.push(ids);
    let seen = 0;
    const at = "2026-12-21T09:35:00.000Z" as AdminFeedbackRow["created_at"];
    for (const row of rows) {
      if (ids.includes(row.id) && !row.seen_at) { row.seen_at = at; seen += 1; }
    }
    return res.end(JSON.stringify({ seen }));
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ detail: "not_found" }));
});

before(async () => { web = await startWebServer(api); browser = await chromium.launch({ channel: "chromium" }); });
after(async () => { await browser?.close(); await web?.stop(); });

test("opening the feedback page clears the nav badge on desktop and mobile while keeping status intact, and new arrivals show it again", async () => {
  for (const viewport of [{ width: 1400, height: 900 }, { width: 390, height: 844 }]) {
    rows = [feedbackRow(2, "第二条新反馈"), feedbackRow(1, "第一条新反馈")];
    seenRequests = [];
    const page = await browser.newPage({ viewport });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
      await visit(page, `${web.origin}/admin/sources`);
      const navLink = page.locator('nav a[href="/admin/feedback"]:visible');
      await expect(navLink).toHaveText(/^反馈\s*2$/);

      await navLink.click();
      await expect(page).toHaveURL(/\/admin\/feedback$/);
      await expect(page.getByText("第二条新反馈")).toBeVisible();
      await expect(navLink).toHaveText("反馈");
      assert.deepEqual(seenRequests, [[2, 1]]);
      // The status filter still reflects unhandled new feedback; only the nav badge clears on view.
      await expect(page.getByRole("link", { name: /^新反馈\s*2$/ })).toBeVisible();

      await page.locator('nav a[href="/admin/sources"]:visible').click();
      await expect(page).toHaveURL(/\/admin\/sources$/);
      await expect(navLink).toHaveText("反馈");

      rows = [feedbackRow(3, "后来又来了一条新反馈"), ...rows];
      await page.reload();
      await expect(navLink).toHaveText(/^反馈\s*1$/);

      await navLink.click();
      await expect(page.getByText("后来又来了一条新反馈")).toBeVisible();
      await expect(navLink).toHaveText("反馈");
      assert.deepEqual(seenRequests, [[2, 1], [3]]);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
});
