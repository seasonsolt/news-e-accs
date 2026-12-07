import "./setup.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { SITE } from "@aihot/site";
import { DAILY_ART_ROTATIONS, DAILY_ART_THEMES, dailyArtForDate, dailyArtMail } from "@aihot/site/daily-art";
import type { ReportCitation, ReportDetail } from "@aihot/contracts/site";
import { addDays } from "@aihot/contracts/time";
import { confirmationMail, dailyIssueMail, frame } from "@aihot/backend/newsletter/mail";
import { siteUrl } from "@aihot/backend/publication/links";

function report(key: string, language: "en" | "zh"): ReportDetail {
  const item: ReportCitation = {
    itemId: "daily-art-lead", title: language === "en" ? "A useful model release" : "一项模型发布",
    summary: language === "en" ? "The release includes documented pricing." : "这次发布给出了定价。",
    sourceName: "Fixture", sourceUrl: "https://example.org/release", sourceIconUrl: null,
    firstParty: true, publishedAt: key + "T00:00:00Z", available: true,
  };
  return {
    kind: "daily", key, issueNumber: 23, title: "Daily briefing", windowStart: key + "T00:00:00Z", windowEnd: key + "T08:00:00Z",
    generatedAt: key + "T08:00:00Z", reportTimeZone: "America/New_York",
    lead: { title: item.title, leadParagraph: language === "en" ? "A practical update <b>with evidence</b>." : "一项有依据的更新 <b>保留原意</b>。" },
    leadItemId: item.itemId, overview: null, highlights: [],
    sections: [{ label: language === "en" ? "Models" : "模型", summary: null, items: [item, { ...item, itemId: "daily-art-second", title: language === "en" ? "Another development" : "另一项进展" }] }],
    flashes: [{ ...item, itemId: null, title: language === "en" ? "A short brief" : "一则快讯" }],
    cover: null, metrics: { sourcesCount: 2, firstPartyEvents: 1 }, readingMinutes: 3, prev: null, next: null, mentions: [],
  };
}

const header = (html: string) => parseHTML(html).document.querySelector("img")!;

function contrast(first: string, second: string): number {
  const luminance = (hex: string) => {
    const channels = hex.slice(1).match(/../g)!.map((channel) => parseInt(channel, 16) / 255)
      .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
  };
  const values = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (values[0]! + 0.05) / (values[1]! + 0.05);
}

test("daily letters select their issue date's shared artwork in both editions and on a later render", (context) => {
  const key = "2026-11-28";
  const english = dailyIssueMail(report(key, "en"), "en");
  const chinese = dailyIssueMail(report(key, "zh"), "zh");
  const expected = siteUrl(dailyArtMail(dailyArtForDate(key)));
  assert.equal(header(english.html).getAttribute("src"), expected);
  assert.equal(header(chinese.html).getAttribute("src"), expected);
  assert.match(expected, /^https?:\/\/.+\.jpg$/);
  context.mock.method(Date, "now", () => Date.parse("2027-01-04T23:30:00Z"));
  assert.deepEqual(dailyIssueMail({ ...report(key, "en"), generatedAt: "2027-01-04T23:30:00Z" }, "en"), english);
  assert.notEqual(header(dailyIssueMail(report(addDays(key, 1), "en"), "en").html).getAttribute("src"), expected);
});

test("every theme has matching headers in both daily letters and readable inline paper, ink and link colors", () => {
  const styles = new Set<string>();
  for (let day = 0; day < DAILY_ART_THEMES.length; day++) {
    const key = addDays(DAILY_ART_ROTATIONS.at(-1)!.from, day);
    const theme = dailyArtForDate(key);
    styles.add(theme.id);
    const mail = dailyIssueMail(report(key, "en"), "en");
    const document = parseHTML(mail.html).document;
    const expectedHeader = siteUrl(dailyArtMail(theme));
    assert.equal(document.querySelector("img")!.getAttribute("src"), expectedHeader, key);
    assert.equal(header(dailyIssueMail(report(key, "zh"), "zh").html).getAttribute("src"), expectedHeader, key);
    assert.equal(document.querySelector('meta[name="color-scheme"]')!.getAttribute("content"), "light");
    assert.ok(document.body.getAttribute("style")!.includes("background:" + theme.paper));
    assert.ok(document.querySelector("h1")!.getAttribute("style")!.includes("color:" + theme.ink));
    assert.ok([...document.querySelectorAll("a")].some((link) => link.getAttribute("style")?.includes("color:" + theme.accent)));
    assert.ok(contrast(theme.ink, theme.paper) >= 4.5, theme.id + " body contrast");
    assert.ok(contrast(theme.accent, theme.paper) >= 4.5, theme.id + " link and button contrast");
    assert.ok(header(mail.html).getAttribute("alt")!.includes(SITE.name));
    assert.ok(header(mail.html).getAttribute("style")!.includes("color:" + theme.ink));
    assert.doesNotMatch(mail.html, /onerror=|background-image:/);
  }
  assert.equal(styles.size, DAILY_ART_THEMES.length, "a full rotation covers the current artwork catalog");
});

test("blocked images and styles leave the issue text, sources, subscription and unsubscribe links usable", () => {
  for (const language of ["en", "zh"] as const) {
    const issue = report("2026-11-28", language);
    const mail = dailyIssueMail(issue, language);
    const document = parseHTML(mail.html).document;
    assert.ok(header(mail.html).getAttribute("alt")!.includes(language === "en" ? "daily briefing" : "日报"));
    document.querySelectorAll("img,style").forEach((node) => node.remove());
    assert.equal(document.querySelector("h1")!.textContent, issue.lead!.title);
    assert.ok(document.body.textContent!.includes(issue.lead!.leadParagraph));
    assert.ok(document.body.textContent!.includes(issue.sections[0]!.items[1]!.summary!));
    assert.ok(document.body.textContent!.includes("Fixture"));
    assert.equal(document.querySelectorAll("b").length, 0, "report text cannot introduce HTML markup");
    const prefix = language === "zh" ? "/zh" : "";
    const links = [...document.querySelectorAll("a")].map((link) => link.getAttribute("href"));
    for (const path of [`${prefix}/daily/${issue.key}?via=newsletter`, `${prefix}/items/daily-art-second?via=newsletter`, `${prefix}/subscribe?via=newsletter`]) {
      assert.ok(links.includes(siteUrl(path)), path);
      assert.ok(mail.text.includes(siteUrl(path)), path + " in plain text");
    }
    assert.ok(links.includes("https://example.org/release"));
    assert.ok(links.includes("{{{RESEND_UNSUBSCRIBE_URL}}}"));
    assert.ok(mail.text.includes("{{{RESEND_UNSUBSCRIBE_URL}}}"));
    assert.ok(mail.text.includes(issue.lead!.leadParagraph));
  }
});

test("confirmation letters stay lightweight and transactional while wallpaper frames keep their plate and dark palette", () => {
  for (const language of ["en", "zh"] as const) {
    const url = siteUrl(language === "zh" ? "/zh/subscribe?token=fixture" : "/subscribe?token=fixture");
    const confirmation = confirmationMail(url, language);
    const document = parseHTML(confirmation.html).document;
    assert.equal(document.querySelectorAll("img").length, 0, "confirmation email loads no remote images");
    assert.doesNotMatch(confirmation.html, /@font-face|display:none|font-size:1px|Spam|Promotions|垃圾邮件/, "confirmation email avoids external fonts, hidden preheaders, and spam-trigger wording");
    assert.doesNotMatch(confirmation.text, /Spam|Promotions|垃圾邮件/);
    assert.ok(document.body.getAttribute("style")!.includes("background:#ffffff"));
    assert.match(confirmation.subject, language === "en" ? /Confirm your .* daily briefing/ : /确认订阅 .* 日报/);
    assert.ok(confirmation.html.indexOf(url) < confirmation.html.indexOf(language === "en" ? "If you did not request this" : "不是你本人"), "primary confirmation CTA sits above the ignore note");
    assert.ok(confirmation.text.includes(url));
  }
  const wallpaper = frame({ inner: "<tr><td>Personal wallpaper link</td></tr>", footer: "Private link", language: "en", plate: "daily", preheader: "Open your link" });
  assert.equal(header(wallpaper).getAttribute("src"), siteUrl("/media/art/mail-daily-v2.jpg"));
  assert.ok(parseHTML(wallpaper).document.body.getAttribute("style")!.includes("background:#120e0a"));
});
