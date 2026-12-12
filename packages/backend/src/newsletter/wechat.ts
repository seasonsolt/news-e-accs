// The daily as the 公众号 column 「AI 早报」. The 公众号 editor and its draft API keep inline styles on
// section/p/span but drop <style>, classes, web fonts and links outside mp.weixin.qq.com, so the body
// carries no links: the article's one 「阅读原文」 link leads to the web edition, where every entry links
// to its source. Laid out like the digest accounts readers know: headlines in the title, a greeting and
// an at-a-glance list, then numbered entries, each with the site's one-line comment once the worker has
// written it (wechat-comments.ts), and a closing that invites comments. Dressed as the site: its deck
// opens and closes the article, and the page between takes the site's ink, hairlines and labels. An
// editor's changes in the workbench (WechatEdits: order, hidden entries, rewritten text, theme) apply
// over the generated column, and an entry with an illustration (wechat-illustrations.ts) prints it under
// its title.
import type { ReportCitation, ReportDetail } from "@aihot/contracts/site";
import { EDITION_WHEN, REPORTS, SITE, subjectAfter } from "@aihot/site";
import { beijingWeekday } from "@aihot/contracts/time";
import { editionPath } from "../publication/distribution.ts";
import { siteUrl } from "../publication/links.ts";
import { esc, issueSections } from "./mail.ts";

export const WECHAT_COLUMN = "AI 早报";
const COMMENT_LABEL = `${SITE.name} 点评`;
/** The draft API's limits for an article's title and digest, in characters. */
export const WECHAT_TITLE_MAX = 32;
export const WECHAT_DIGEST_MAX = 120;
/** Chinese reading speed for the greeting's estimate, in characters a minute. */
const CHARS_PER_MINUTE = 400;

/**
 * The page colours (ink to accent) and the deck's, the dark band that opens and closes the article as it
 * opens every page of the site (deck: its ground, deckInk/deckDim: its text, heat: the kicker, heatHi:
 * the figures, brass: its rule). deckDim and brass are the site's translucent ink and brass mixed over
 * the ground, as solid colours.
 */
interface Palette {
  ink: string; ink2: string; ink3: string; ink4: string; line: string; tint: string; accent: string;
  deck: string; deckInk: string; deckDim: string; heat: string; heatHi: string; brass: string;
}
/** The column's looks: the same layout in different colours, picked per issue in the workbench. 琥珀 is the site's own. */
export const WECHAT_THEMES = {
  amber: { label: "琥珀", palette: {
    ink: "#2a1f16", ink2: "#3b2e22", ink3: "#62513f", ink4: "#8a7862", line: "#e7dcc5", tint: "#f8f2e5", accent: "#955418",
    deck: "#120e0a", deckInk: "#f4ecdc", deckDim: "#a39a8b", heat: "#ff6a1a", heatHi: "#ffd9a0", brass: "#6b5123",
  } },
  ink: { label: "墨色", palette: {
    ink: "#1f2328", ink2: "#33373d", ink3: "#4b5058", ink4: "#868b93", line: "#e4e5e7", tint: "#f4f4f5", accent: "#1f2328",
    deck: "#16181b", deckInk: "#f2f3f4", deckDim: "#9a9ea5", heat: "#c7cbd1", heatHi: "#ffffff", brass: "#3d4148",
  } },
  blue: { label: "深蓝", palette: {
    ink: "#17202e", ink2: "#2b3647", ink3: "#435066", ink4: "#7d889a", line: "#dfe6f0", tint: "#eef3fb", accent: "#1f5fbf",
    deck: "#0d1522", deckInk: "#eef3fb", deckDim: "#93a0b4", heat: "#6ea8ff", heatHi: "#d9e8ff", brass: "#27406a",
  } },
} satisfies Record<string, { label: string; palette: Palette }>;
export type WechatTheme = keyof typeof WECHAT_THEMES;
export const isWechatTheme = (value: unknown): value is WechatTheme => typeof value === "string" && Object.hasOwn(WECHAT_THEMES, value);

/** One numbered entry: a citation and the section it is filed under. */
export type WechatEntry = ReportCitation & { section: string };

/** What an editor changed in an issue; every field is optional and absent means "as generated". */
export interface WechatEdits {
  title?: string;
  digest?: string;
  theme?: WechatTheme;
  /** Entry keys in the editor's order; entries not listed follow in generated order. */
  order?: string[];
  hidden?: string[];
  /** Per entry key; an empty comment or follow-up line removes the generated one. */
  entries?: Record<string, { title?: string; body?: string; comment?: string; followUpNote?: string }>;
  /** Topic headings the editor rewrote, by the topic's place in the generated topics ("0", "1", …). */
  topicTitles?: Record<string, string>;
  /** Entries the editor moved, by entry key: the topic's place, or -1 for none. */
  topicOf?: Record<string, number>;
}

/** An entry's picture as printed: where from, and the line under it (its source, or that it was drawn). */
export interface WechatImage { src: string; caption: string | null }

/** The day's topics as the worker grouped them (wechat-topics.ts), and the follow-up lines by entry key. */
export interface WechatTopics {
  topics: Array<{ title: string; entries: string[] }>;
  followups: Record<string, string>;
}

/** An entry as the workbench shows it: what is printed, and what was generated before the edits. */
export interface ColumnEntry {
  key: string;
  section: string;
  sourceName: string;
  firstParty: boolean;
  otherSources?: number;
  followUp?: string;
  /** What is new since the earlier daily that carried the event; null without one. */
  followUpNote: string | null;
  /** The entry's topic, by its place in the article's topics; null when it stands alone. */
  topic: number | null;
  related: string[];
  /** Added after the daily's own entries (wechat-column.ts). */
  added: boolean;
  hidden: boolean;
  title: string;
  body: string | null;
  comment: string | null;
  /** The entry's illustration: where the article prints it from, and the page a found one is from; null without one. */
  image: WechatImage | null;
  generated: { title: string; body: string | null; comment: string | null; followUpNote: string | null; topic: number | null };
}

export interface WechatArticle {
  title: string;
  digest: string;
  /** The title and digest the column would have without the editor's. */
  defaults: { title: string; digest: string };
  /** For the article's 「阅读原文」 field. */
  readMoreUrl: string;
  theme: WechatTheme;
  html: string;
  text: string;
  /** Every entry as printed, hidden ones included: the editor's order, each topic gathered where its first entry stands, the entries in no topic after the topics. */
  entries: ColumnEntry[];
  /** The topics' headings, and the generated ones. */
  topics: Array<{ title: string; generated: string }>;
  /** Printed entries from the daily itself, those added after them, and how many printed carry a comment. */
  counts: { daily: number; added: number; commented: number };
}

const length = (s: string) => Array.from(s).length;

function clip(s: string, max: number): string {
  const chars = Array.from(s.trim());
  return chars.length <= max ? chars.join("") : `${chars.slice(0, max - 1).join("")}…`;
}

const monthDay = (key: string) => {
  const [, m, d] = key.split("-").map(Number) as [number, number, number];
  return `${m} 月 ${d} 日`;
};

const two = (n: number) => String(n).padStart(2, "0");

/** The heading of entries standing alone after a topic. */
const OTHERS = "其他消息";

/** An entry's stable key across regenerations: its item, else its headline. */
export const entryKey = (e: { itemId: string | null; title: string }) => e.itemId ?? `title:${e.title}`;

/**
 * The column's title: as many of the first headlines as fit after the column name, so the article
 * list shows what the day holds. The lead alone is clipped when even it does not fit. An export
 * always has at least one entry.
 */
function packTitle(headlines: string[]): string {
  const prefix = `${WECHAT_COLUMN}｜`;
  let title = "";
  for (const h of headlines) {
    const next = title ? `${title}；${h}` : h;
    if (length(prefix + next) > WECHAT_TITLE_MAX) break;
    title = next;
  }
  return title ? prefix + title : clip(prefix + (headlines[0] ?? ""), WECHAT_TITLE_MAX);
}

/**
 * The daily's entries in reading order, the lead first (its body is the lead paragraph), then `extra`.
 * Each entry keeps its section as a label; the column numbers entries instead of grouping them.
 */
export function wechatEntries(report: ReportDetail, extra: WechatEntry[]): Array<WechatEntry & { body: string | null; added: boolean }> {
  const daily: WechatEntry[] = [
    ...issueSections(report).flatMap((s) => s.items.map((i) => ({ ...i, section: s.label }))),
    ...report.flashes.filter((i) => i.available).map((i) => ({ ...i, section: "快讯" })),
  ];
  const lead = report.lead && (daily.find((e) => e.itemId !== null && e.itemId === report.leadItemId) ?? daily[0]);
  const rest = daily.filter((e) => e !== lead);
  return [
    ...(lead ? [{ ...lead, title: report.lead!.title, body: report.lead!.leadParagraph, added: false }] : []),
    ...rest.map((e) => ({ ...e, body: e.summary, added: false })),
    ...extra.map((e) => ({ ...e, body: e.summary, added: true })),
  ];
}

/** The generated entries with the comments, topics and the editor's changes applied, printed order (see WechatArticle.entries). */
function columnEntries(
  report: ReportDetail, extra: WechatEntry[], comments: ReadonlyMap<string, string>, edits: WechatEdits, images: ReadonlyMap<string, WechatImage>,
  topics: WechatTopics,
): ColumnEntry[] {
  const hidden = new Set(edits.hidden ?? []);
  const topicOf = new Map(topics.topics.flatMap((t, i) => t.entries.map((key) => [key, i] as const)));
  const entries = wechatEntries(report, extra).map((e): ColumnEntry => {
    const key = entryKey(e);
    const generated = {
      title: e.title, body: e.body, comment: (e.itemId && comments.get(e.itemId)) || null,
      followUpNote: (e.followUp && topics.followups[key]) || null, topic: topicOf.get(key) ?? null,
    };
    const edit = edits.entries?.[key] ?? {};
    const moved = edits.topicOf?.[key];
    return {
      key, section: e.section, sourceName: e.sourceName, firstParty: e.firstParty, otherSources: e.otherSources, followUp: e.followUp,
      related: (e.related ?? []).filter((r) => r.available).map((r) => r.title),
      added: e.added, hidden: hidden.has(key), generated,
      title: edit.title?.trim() || generated.title,
      body: edit.body === undefined ? generated.body : edit.body.trim() || null,
      comment: edit.comment === undefined ? generated.comment : edit.comment.trim() || null,
      followUpNote: edit.followUpNote === undefined ? generated.followUpNote : edit.followUpNote.trim() || null,
      topic: moved === undefined ? generated.topic : moved >= 0 && moved < topics.topics.length ? moved : null,
      image: images.get(key) ?? null,
    };
  });
  const rank = new Map((edits.order ?? []).map((key, i) => [key, i]));
  const ordered = entries
    .map((e, i) => ({ e, at: rank.get(e.key) ?? rank.size + i }))
    .sort((a, b) => a.at - b.at)
    .map(({ e }) => e);
  // A topic is printed where its first entry stands, its other entries after it in the editor's order;
  // entries in no topic stay put before the first topic (the lead) and gather after the last one.
  const first = new Map<number, number>();
  ordered.forEach((e, i) => { if (e.topic !== null && !first.has(e.topic)) first.set(e.topic, i); });
  const opening = Math.min(ordered.length, ...first.values());
  return ordered
    .map((e, i) => ({ e, at: e.topic !== null ? first.get(e.topic)! : i < opening ? i : ordered.length + i, i }))
    .sort((a, b) => a.at - b.at || a.i - b.i)
    .map(({ e }) => e);
}

function note(e: ColumnEntry): string {
  return [
    e.section,
    `来源：${e.sourceName}`,
    ...(e.otherSources ? [`另有 ${e.otherSources} 家信源报道`] : []),
    ...(e.followUp && !e.followUpNote ? [`${monthDay(e.followUp)}早报报道过此事`] : []),
  ].join(" · ");
}

/** `comments` by item id; `edits` from the workbench; `images`, the illustrations by entry key; `topics` as the worker grouped the day. */
export function wechatArticle(
  report: ReportDetail, extra: WechatEntry[] = [], comments: ReadonlyMap<string, string> = new Map(), edits: WechatEdits = {},
  images: ReadonlyMap<string, WechatImage> = new Map(), topics: WechatTopics = { topics: [], followups: {} },
): WechatArticle {
  const all = columnEntries(report, extra, comments, edits, images, topics);
  const headings = topics.topics.map((t, i) => ({ title: edits.topicTitles?.[String(i)]?.trim() || t.title, generated: t.title }));
  const entries = all.filter((e) => !e.hidden);
  const theme = edits.theme ?? "amber";
  const C = WECHAT_THEMES[theme].palette;
  const host = new URL(siteUrl("/")).host;
  const headerLine = `${WECHAT_COLUMN} · ${monthDay(report.key)} · ${beijingWeekday(report.key)} · 第 ${report.issueNumber} 期`;
  const readable = entries.reduce((n, e) => n + length(e.title) + length(e.body ?? "") + length(e.comment ?? ""), 0);
  const minutes = Math.max(1, Math.round(readable / CHARS_PER_MINUTE));
  const greeting = `早上好，今天 ${entries.length} 条 AI 新闻，约 ${minutes} 分钟读完。`;
  const invite = "你最关注今天哪一条？欢迎在评论区聊聊。";
  const closing = "点击文末「阅读原文」，查看网页版早报和每条消息的原文出处。";
  const signature = `${WECHAT_COLUMN}${EDITION_WHEN.daily} 更新 · ${host}`;

  // The site's look in the editor's terms: the deck (a dark band with the issue's kicker, headline and
  // figures) opens the article, hairlines part the entries, a short bar leads each spaced label, and a
  // second band closes it with the site's name. The glow is a background image over the ground colour,
  // so the band stays dark should the editor drop it.
  const sources = new Set(entries.map((e) => e.sourceName)).size;
  const firstParty = entries.filter((e) => e.firstParty).length;
  const figures: Array<[number, string]> = [
    [entries.length, `${REPORTS.entry.measure}${REPORTS.entry.noun}`],
    [sources, REPORTS.metricUnits.sourcesCount],
    ...(firstParty ? [[firstParty, REPORTS.metricUnits.firstPartyEvents] satisfies [number, string]] : []),
  ];
  const figure = ([value, unit]: [number, string]) =>
    `<section style="display:inline-block;margin:0 28px 0 0;vertical-align:top;"><span style="display:block;margin:0 0 6px;font-size:34px;font-weight:bold;line-height:1;color:${C.heatHi};text-shadow:0 0 20px ${C.heat}80;">${value}</span>${esc(unit)}</section>`;
  const wordmark = (size: number) => `<span style="font-family:Georgia,'Times New Roman',serif;font-style:italic;font-weight:normal;font-size:${size}px;letter-spacing:0;color:${C.deckInk};">${esc(SITE.name)}</span>`;
  const kicker = (label: string) =>
    `<p style="margin:0;font-size:12px;font-weight:bold;line-height:1.6;letter-spacing:4px;color:${C.accent};"><span style="display:inline-block;width:22px;height:2px;margin:0 10px 0 0;vertical-align:middle;border-radius:2px;background-color:${C.accent};"></span>${esc(label)}</p>`;
  const deck = (inner: string, glow: string) =>
    `<section style="padding:22px 20px;border-radius:12px;background-color:${C.deck};background-image:radial-gradient(ellipse at ${glow},${C.heat}38,${C.heat}00 70%);color:${C.deckInk};">${inner}</section>`;

  const masthead = deck([
    `<p style="margin:0;font-size:14px;font-weight:bold;line-height:1.4;letter-spacing:2px;">${wordmark(20)}　${esc(WECHAT_COLUMN)}</p>`,
    `<p style="margin:14px 0 0;font-family:Menlo,Consolas,monospace;font-size:12px;line-height:1.6;letter-spacing:1px;color:${C.heat};">${esc(`${monthDay(report.key)} · ${beijingWeekday(report.key)} · 第 ${report.issueNumber} 期`)}</p>`,
    `<p style="margin:8px 0 0;font-size:26px;font-weight:900;line-height:1.3;color:${C.deckInk};">${esc(subjectAfter(`今天的 ${entries.length} ${REPORTS.entry.measure}`, REPORTS.entry.noun))}</p>`,
    `<p style="margin:8px 0 0;font-size:14px;line-height:1.7;color:${C.deckDim};">早上好，约 ${minutes} 分钟读完。</p>`,
    `<section style="margin:18px 0 0;padding:16px 0 0;border-top:1px solid ${C.brass};font-size:12px;line-height:1.5;color:${C.deckDim};">${figures.map(figure).join("")}</section>`,
  ].join(""), "100% 0%");

  // Each list sets its rows' type once, and the at-a-glance list its hanging numbers, for the rows to
  // inherit (the editor keeps inline styles): an article holds at most 20,000 characters of markup.
  const glance = entries.map((e, k) =>
    `<p style="margin:${k ? 8 : 0}px 0 0;"><span style="display:inline-block;width:30px;text-indent:0;font-weight:bold;color:${C.accent};">${two(k + 1)}</span>${esc(e.title)}</p>`).join("");

  const byline = (e: ColumnEntry) => `<span style="padding:1px 6px;border-radius:5px;background-color:${C.tint};color:${C.accent};">${esc(e.section)}</span>　` + [
    esc(e.sourceName) + (e.firstParty ? " · 一手" : ""),
    ...(e.otherSources ? [`另有 ${e.otherSources} 家信源报道`] : []),
    ...(e.followUp && !e.followUpNote ? [`跟进 ${esc(monthDay(e.followUp))}早报`] : []),
  ].join(" · ");
  // A topic's heading opens its entries; the entries in no topic after them open under 「其他消息」.
  const heading = (k: number): string | null => {
    const e = entries[k]!;
    const before = k > 0 ? entries[k - 1]!.topic : null;
    if (e.topic !== null) return e.topic !== before || k === 0 ? headings[e.topic]!.title : null;
    return before !== null ? OTHERS : null;
  };
  const body = entries.map((e, k) => [
    ...(heading(k) ? [`<p style="margin:${k ? 16 : 0}px 0 0;padding:10px 14px;border-left:4px solid ${C.accent};border-radius:2px;background-color:${C.tint};font-size:17px;font-weight:bold;line-height:1.5;color:${C.ink};">${esc(heading(k)!)}</p>`] : []),
    `<section style="padding:24px 0;border-top:1px solid ${C.line};">`,
    `<p style="margin:0;font-size:12px;line-height:1.6;color:${C.ink3};"><span style="font-size:22px;font-weight:bold;color:${C.accent};">${two(k + 1)}</span>　${byline(e)}</p>`,
    `<p style="margin:10px 0 0;font-size:18px;font-weight:bold;line-height:1.5;color:${C.ink};">${esc(e.title)}</p>`,
    ...(e.followUp && e.followUpNote ? [`<p style="margin:8px 0 0;font-size:14px;line-height:1.7;color:${C.ink3};"><span style="font-weight:bold;color:${C.accent};">跟进 ${esc(monthDay(e.followUp))}早报</span>　${esc(e.followUpNote)}</p>`] : []),
    ...(e.image ? [`<p style="margin:14px 0 0;"><img src="${esc(e.image.src)}" alt="" style="display:block;width:100%;height:auto;border-radius:10px;"></p>`] : []),
    ...(e.image?.caption ? [`<p style="margin:6px 0 0;font-size:12px;line-height:1.5;color:${C.ink4};">${esc(e.image.caption)}</p>`] : []),
    ...(e.body ? [`<p style="margin:10px 0 0;text-align:justify;">${esc(e.body)}</p>`] : []),
    ...(e.related.length ? [`<p style="margin:10px 0 0;font-size:13.5px;line-height:1.7;color:${C.ink3};">${e.related.map((r) => `<span style="color:${C.ink4};">·</span> ${esc(r)}`).join("<br>")}</p>`] : []),
    ...(e.comment ? [`<p style="margin:14px 0 0;padding:12px 14px;border-radius:8px;background-color:${C.tint};color:${C.ink};"><span style="font-weight:bold;color:${C.accent};">${esc(COMMENT_LABEL)}</span>　${esc(e.comment)}</p>`] : []),
    `</section>`,
  ].join("")).join("\n");

  const html = [
    `<section style="font-size:16px;line-height:1.75;color:${C.ink};letter-spacing:0.5px;">`,
    masthead,
    `<section style="margin:20px 0 0;padding:16px;border-radius:12px;background-color:${C.tint};">`,
    kicker("今日速览"),
    `<section style="margin:10px 0 0;padding:0 0 0 30px;text-indent:-30px;font-size:15px;line-height:1.6;">`,
    glance,
    `</section>`,
    `</section>`,
    `<section style="margin:32px 0 0;">`,
    kicker("今日看点"),
    `<section style="margin:12px 0 0;border-bottom:1px solid ${C.line};font-size:15px;line-height:1.85;color:${C.ink2};">`,
    body,
    `</section>`,
    `</section>`,
    `<p style="margin:28px 0 0;font-size:15px;line-height:1.75;color:${C.ink};text-align:center;">${esc(invite)}</p>`,
    `<p style="margin:8px 0 0;font-size:13px;line-height:1.7;color:${C.ink4};text-align:center;">${esc(closing)}</p>`,
    `<section style="margin:24px 0 0;">`,
    deck([
      `<p style="margin:0;line-height:1.2;text-align:center;">${wordmark(22)}</p>`,
      `<p style="margin:6px 0 0;font-size:12px;line-height:1.6;letter-spacing:1px;text-align:center;color:${C.deckDim};">${esc(signature)}</p>`,
    ].join(""), "50% 120%"),
    `</section>`,
    `</section>`,
  ].join("\n");

  const text = [
    headerLine,
    "",
    greeting,
    "",
    "【今日速览】",
    ...entries.map((e, k) => `${two(k + 1)} ${e.title}`),
    "",
    ...entries.flatMap((e, k) => [
      ...(heading(k) ? [`【${heading(k)}】`, ""] : []),
      `${two(k + 1)} ${e.title}`,
      ...(e.followUp && e.followUpNote ? [`跟进 ${monthDay(e.followUp)}早报：${e.followUpNote}`] : []),
      ...(e.body ? [e.body] : []),
      ...(e.related.length ? [`相关：${e.related.join("；")}`] : []),
      ...(e.comment ? [`${COMMENT_LABEL}：${e.comment}`] : []),
      note(e),
      "",
    ]),
    invite,
    closing,
    signature,
  ].join("\n");

  const added = entries.filter((e) => e.added).length;
  const defaults = { title: packTitle(entries.map((e) => e.title)), digest: clip(entries[0]?.body ?? greeting, WECHAT_DIGEST_MAX) };
  return {
    title: edits.title?.trim() || defaults.title,
    digest: edits.digest?.trim() || defaults.digest,
    defaults,
    readMoreUrl: siteUrl(editionPath(`/daily/${report.key}`, "zh")),
    theme,
    html,
    text,
    entries: all,
    topics: headings,
    counts: { daily: entries.length - added, added, commented: entries.filter((e) => e.comment).length },
  };
}
