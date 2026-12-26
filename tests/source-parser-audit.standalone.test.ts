// Failures found in source audits: product/version labels parsed as dates, rolled-over calendar
// dates, and dated help-center sections collected as a single article or without their full body.
import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";
import { config } from "@aihot/backend/config";
import { contentHash } from "@aihot/backend/content/materials";
import { unsupportedConfig } from "@aihot/backend/sources/config-keys";
import { fetchWebList } from "@aihot/backend/sources/web-list";
import { parseLooseDate } from "@aihot/backend/sources/dates";

const section = (id: string, date: string, title: string, body: string) =>
  `<div class="intercom-interblocks-subheading3"><h3 id="${id}">${date}</h3></div>` +
  `<div class="intercom-interblocks-paragraph"><p><b>${title}</b></p></div>` +
  `<div class="intercom-interblocks-paragraph"><p>${body}</p></div>`;
const older = section("h_older", "September 25, 2026", "Build plugins", "Create a plugin and track its review.");
const newest = section("h_newest", "September 28, 2026", "A model launch", 'A new model is available. <a href="/docs/new">Read about it</a>.');
let prepend = false;
const server = http.createServer((req, res) => {
  if (req.url === "/notes.md") {
    res.setHeader("content-type", "text/markdown");
    res.end(`# Release notes\n\n## November 2, 2026 {% id="11-02-2026" %}\n\n**Model deprecation:** Migrate to [the replacement](/docs/models/new).\n\n## October 30, 2026 {% id="10-30-2026" %}\n\nComputer use is generally available.\n`);
    return;
  }
  if (req.url === "/dated-h3.md") {
    res.setHeader("content-type", "text/markdown");
    res.end(`---\ntitle: Claude Platform release notes\n---\n\nIntro text.\n\n### December 22, 2026\n\n* Resumable Messages launched in beta. See [docs](/docs/en/resumption).\n\n### December 21, 2026\n\n* Launched Claude Opus 5.6.\n`);
    return;
  }
  if (req.url === "/dated-h4.md") {
    res.setHeader("content-type", "text/markdown");
    res.end(`# Updates\n\n## What's new\n\n### Undated highlight\n\nIgnore this section.\n\n## Changelog\n\n### December, 2026\n\n#### Dec 15\n\nFeature · API: v1/webhooks\n\nCreate webhook endpoints and send test events.\n\n#### Dec 15\n\nUpdate\n\nThe self-serve fine-tuning API shut down.\n`);
    return;
  }
  res.setHeader("content-type", "text/html");
  if (req.url === "/redirect") {
    res.writeHead(302, { location: "/help/notes" });
    res.end();
    return;
  }
  res.end(`<html><body><h1>Release notes</h1><article>` +
    `<div class="intercom-interblocks-subheading"><h2 id="h_month">September 2026</h2></div>` +
    (prepend ? section("h_future", "October 1, 2026", "Another release", "A separate update.") : "") + newest + older +
    `<div class="intercom-interblocks-subheading3"><h3 id="h_empty">September 20, 2026</h3></div>` +
    `<div><p> </p></div><div class="intercom-interblocks-subheading"><h2 id="h_old_month">August 2026</h2></div>` +
    `</article><footer>Help center footer</footer></body></html>`);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const previousPrivateFetch = config.allowPrivateNetworkFetch;
config.allowPrivateNetworkFetch = true;
after(async () => {
  config.allowPrivateNetworkFetch = previousPrivateFetch;
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const source = { config: { url: base + "/redirect", parseMode: "intercom_changelog", publishedAtUtcOffset: "+00:00" } } as never;

test("Markdown changelog sections keep explicit anchors, publication days and separate complete bodies", async () => {
  const draft = { config: { url: base + "/notes.md", baseUrl: base + "/docs/changelog", parseMode: "markdown_changelog", preserveUrlFragment: true, publishedAtUtcOffset: "+00:00" } } as never;
  const items = await fetchWebList(draft);
  assert.deepEqual(unsupportedConfig("web_list", (draft as { config: Record<string, unknown> }).config), []);
  assert.deepEqual(items.map(item => [item.url, item.title, item.publicationTime, item.bodyStatus]), [
    [base + "/docs/changelog#11-02-2026", "November 2, 2026", "2026-11-02", "ok"],
    [base + "/docs/changelog#10-30-2026", "October 30, 2026", "2026-10-30", "ok"],
  ]);
  assert.match(items[0]!.bodyHtml!, new RegExp(`href="${base}/docs/models/new"`));
  assert.match(items[0]!.bodyText!, /Model deprecation/);
  assert.doesNotMatch(items[0]!.bodyText!, /Computer use|Release notes/);
  assert.match(items[1]!.bodyText!, /Computer use is generally available/);
});

test("dates require a real complete calendar day, never a product version or an impossible day", () => {
  for (const value of ["Version 3", "Sonnet 5", "5", "September 2026", "2026-02-30", "2026/02/30 12:00", "2026年4月31日", "February 30, 2026"]) {
    assert.equal(parseLooseDate(value), null, value);
  }
  assert.equal(parseLooseDate("February 29, 2024", "+00:00")?.toISOString(), "2024-02-29T00:00:00.000Z");
});

test("Intercom daily sections have independent URLs, dates and complete bodies without month headings or empty days", async () => {
  assert.deepEqual(unsupportedConfig("web_list", (source as { config: Record<string, unknown> }).config), []);
  const items = await fetchWebList(source);
  assert.deepEqual(items.map((item) => [item.url, item.title, item.publishedAt?.toISOString(), item.bodyStatus]), [
    [base + "/help/notes#h_newest", "A model launch", "2026-09-28T00:00:00.000Z", "ok"],
    [base + "/help/notes#h_older", "Build plugins", "2026-09-25T00:00:00.000Z", "ok"],
  ]);
  assert.notEqual(items[0]!.identityKey, items[1]!.identityKey);
  assert.match(items[0]!.bodyHtml!, new RegExp(`href="${base}/docs/new"`));
  assert.doesNotMatch(items[0]!.bodyText!, /Build plugins|Help center footer/);
});

test("inserting a new help-center section does not change older identities or material hashes", async () => {
  const before = await fetchWebList(source);
  prepend = true;
  const after = await fetchWebList(source);
  for (const item of before) {
    const same = after.find((candidate) => candidate.identityKey === item.identityKey);
    assert.ok(same);
    assert.equal(contentHash(same), contentHash(item));
  }
});

test("dated Markdown release notes parse H3 full dates and H3 month/H4 day entries without collapsing same-day items", async () => {
  const h3 = await fetchWebList({
    config: { url: base + "/dated-h3.md", baseUrl: base + "/docs/en/release-notes/overview", parseMode: "markdown_changelog", preserveUrlFragment: true, publishedAtUtcOffset: "-08:00" },
  } as never);
  assert.deepEqual(h3.map(item => [item.url, item.title, item.publicationTime, item.bodyStatus]), [
    [base + "/docs/en/release-notes/overview#2026-12-22", "December 22, 2026", "2026-12-22", "ok"],
    [base + "/docs/en/release-notes/overview#2026-12-21", "December 21, 2026", "2026-12-21", "ok"],
  ]);
  assert.match(h3[0]!.bodyHtml!, new RegExp(`href="${base}/docs/en/resumption"`));
  assert.doesNotMatch(h3[0]!.bodyText!, /Opus 5\.6/);

  const h4 = await fetchWebList({
    config: { url: base + "/dated-h4.md", baseUrl: base + "/api/docs/changelog", parseMode: "markdown_changelog", preserveUrlFragment: true, publishedAtUtcOffset: "-08:00" },
  } as never);
  assert.equal(h4.length, 2, "undated What's new section is ignored");
  assert.equal(h4[0]!.publicationTime, "2026-12-15");
  assert.equal(h4[1]!.publicationTime, "2026-12-15");
  assert.notEqual(h4[0]!.url, h4[1]!.url, "two entries on the same day keep distinct fragment URLs");
  assert.notEqual(h4[0]!.identityKey, h4[1]!.identityKey);
  assert.equal(h4[0]!.title, "Feature · API: v1/webhooks");
  assert.equal(h4[1]!.title, "Update: The self-serve fine-tuning API shut down.");
  assert.equal(h4[0]!.bodyStatus, "ok");
  assert.equal(h4[1]!.bodyStatus, "ok");
});
