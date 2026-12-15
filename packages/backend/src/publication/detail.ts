// Item detail and Markdown export, both behind the same visibility and licence rules.
import type { FactMediaView, ItemDetail, MediaView, OutlineEntry, SiteItemDetail, StoryBrief, StoryRef } from "@aihot/contracts/site";
import { SITE } from "@aihot/site";
import { bodyToMarkdown } from "../content/markdown.ts";
import { withCover, type Cover } from "../content/cover.ts";
import { sql } from "../db.ts";
import { isChineseText, stripTagMarkup } from "../lib/text.ts";
import { proxyBodyImages } from "../media/imgproxy.ts";
import { sha256 } from "../lib/ids.ts";
import { textToHtml } from "../content/sanitize.ts";
import { xArticleBody } from "../content/posts.ts";
import { eventPageCondition, isChineseBody, ITEM_COLUMNS, ITEM_FROM, mediaView, previewView, seatHolders, showsPost, thinPageCondition, toItemSummary, xView, type ItemRow } from "./items.ts";
import { evidenceCondition, listedCondition, ownFactEvidenceCondition } from "./scope.ts";
import { loadStoriesProse } from "./stories.ts";
import { hasItemPage, publicSourceName } from "./rules.ts";
import { targetLanguageProse } from "./content-source.ts";
import { localizePublication } from "./content-language.ts";
import { bodyEditionReady, editionPath, editionReady, EditionUnavailableError, type DistributionLanguage } from "./distribution.ts";
import { siteUrl } from "./links.ts";
import { tagTopics, topicLinks, topicMembership } from "./topics.ts";
import { firstDaily } from "./reports.ts";
import { mentionsIn } from "./mentions.ts";

type BodyInputRow = ItemRow & {
  /** A post's long X Article as its page shows it (xArticleHtml); lists leave it out. */
  x_article_html: string | null;
  body_html: string | null;
  body_text: string | null;
  cover: Cover | null;
  tr_html: string | null;
  tr_complete: boolean | null;
};

interface DetailRow extends BodyInputRow {
  body_status: string;
  topics: string[];
  thin: boolean;
  /** Its event page stands for it in search (eventPageCondition). */
  event_page: boolean;
}

/** The fact card quotes at most one sentence of this length. */
const QUOTE_CHARS = 200;

/** One short quote: the evidence's first sentence, or nothing when even that is longer than QUOTE_CHARS. */
export function shortQuote(text: string | null | undefined): string | null {
  const t = text?.replace(/\s+/g, " ").trim();
  if (!t) return null;
  const first = /^.+?(?:[.!?](?=\s|$)|[。！？])/u.exec(t)?.[0] ?? t;
  return first.length <= QUOTE_CHARS ? first : null;
}

const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

/**
 * What analysis already worked out about a public report: its fact (only while the report is still
 * evidence of it), whether the author is the news's source, an X post's counts at collection, and the
 * event's digest. Read from stored rows; nothing here calls a model.
 */
async function loadContext(row: DetailRow, now: Date): Promise<Pick<ItemDetail, "fact" | "authorRole" | "xCounts"> & { digest: string | null; brief: StoryBrief | null; storyEditorialLanguage?: "en" | "zh" }> {
  const [r] = await sql<{
    subject: string | null; action: string | null; object: string | null; occurred_at: Date | null; evidence: string | null;
    fact_found: boolean; author_role: string | null; raw: Record<string, unknown> | null; story_id: number | null;
  }[]>`
    SELECT f.subject, f.action, f.object, f.occurred_at, fa.evidence, f.id IS NOT NULL AS fact_found,
      an.output->>'authorRole' AS author_role, a.raw, st.id AS story_id
    FROM publications p JOIN articles a ON a.id = p.article_id
    LEFT JOIN analyses an ON an.id = p.analysis_id
    LEFT JOIN stories st ON st.id = p.story_id AND st.merged_into IS NULL
    LEFT JOIN facts f ON f.id = p.fact_id AND ${ownFactEvidenceCondition()}
    LEFT JOIN fact_articles fa ON fa.fact_id = f.id AND fa.article_id = p.article_id
    WHERE p.article_id = ${row.id}`;
  if (!r) return { fact: null, authorRole: null, xCounts: null, digest: null, brief: null };
  const words = [r.subject, r.action, r.object].filter(Boolean).join(" ");
  // A post the site does not show is full text (rules.ts POLICY): none of it is quoted either.
  const quote = row.channel === "x" && !showsPost(row) ? null : shortQuote(r.evidence);
  const fact = r.fact_found && (r.subject || r.action || r.occurred_at || quote)
    ? { subject: r.subject, action: r.action, object: r.object, occurredAt: r.occurred_at?.toISOString() ?? null, quote,
        language: /\p{Script=Han}/u.test(words) ? "zh" as const : "en" as const }
    : null;
  const raw = r.raw ?? {};
  const xCounts = row.channel === "x" && [raw.views, raw.favorite, raw.retweet, raw.reply].some((v) => count(v) !== null)
    ? { views: count(raw.views), favorite: count(raw.favorite), retweet: count(raw.retweet), reply: count(raw.reply), collectedAt: typeof raw.countsAt === "string" ? raw.countsAt : row.discovered_at.toISOString() }
    : null;
  const storyProse = r.story_id === null ? null : (await loadStoriesProse([Number(r.story_id)], now)).get(Number(r.story_id)) ?? null;
  return {
    fact,
    authorRole: r.author_role === "principal" || r.author_role === "relayer" ? r.author_role : null,
    xCounts,
    digest: storyProse?.digest ?? null,
    brief: storyProse?.brief ?? null,
    ...(storyProse ? { storyEditorialLanguage: storyProse.editorialLanguage } : {}),
  };
}

/**
 * Already-public visuals from official/first-party X posts covering the exact same fact, shown on
 * summary-mode web reports that carry no licensed body of their own. Strictly enforces `showsPost`
 * and never exposes unlicensed web article body images.
 */
async function loadFactMedia(row: DetailRow, now: Date): Promise<FactMediaView | null> {
  if (row.channel === "x" || row.fact_id === null || row.visibility !== "public") return null;
  const candidates = await sql<{
    id: string; url: string; channel: string; body_mode: string; source_name: string; x_post: Record<string, any> | null;
  }[]>`
    SELECT p.article_id AS id, p.url, p.channel, p.body_mode, s.name AS source_name, a.x_post
    FROM fact_articles fa
    JOIN publications p ON p.article_id = fa.article_id
    JOIN articles a ON a.id = p.article_id
    JOIN sources s ON s.id = p.source_id
    WHERE fa.fact_id = ${row.fact_id}
      AND fa.article_id <> ${row.id}
      AND p.channel = 'x'
      AND ${evidenceCondition()}
      AND ${listedCondition(now)}
      AND (s.first_party OR s.tier IN ('T1', 'T1_5'))
      AND jsonb_array_length(coalesce(a.x_post->'media', '[]'::jsonb)) > 0
    ORDER BY s.first_party DESC, p.selected DESC, p.timeline_at ASC
    LIMIT 6`;
  const visible = candidates.filter((c) => showsPost(c));
  const mapItems = (c: (typeof visible)[number]) =>
    ((c.x_post?.media ?? []) as Array<Record<string, any>>)
      .slice(0, 4)
      .map((m) => mediaView(m, "full", true))
      .filter((v): v is MediaView => v !== null);
  // Prefer official chart/figure images over video-only stills.
  let picked: { row: (typeof visible)[number]; items: MediaView[] } | null = null;
  for (const c of visible) {
    const items = mapItems(c);
    if (!items.length) continue;
    const hasImage = items.some((m) => m.kind === "image");
    if (hasImage) {
      picked = { row: c, items: items.filter((m) => m.kind === "image").slice(0, 4) };
      break;
    }
    if (!picked) picked = { row: c, items };
  }
  if (!picked) return null;
  return {
    sourceName: publicSourceName(picked.row.source_name),
    itemId: picked.row.id,
    postUrl: picked.row.url,
    items: picked.items,
  };
}

/** `detail` is the canonical article (exports read it); `item` is what a page of the requested body language shows. */
export type DetailResult =
  | { kind: "found"; detail: ItemDetail; item: SiteItemDetail; row: DetailRow }
  | { kind: "not_found" };

/** Adds stable ids to h2–h4 and returns the outline. */
export function withOutline(html: string): { html: string; outline: OutlineEntry[] } {
  const outline: OutlineEntry[] = [];
  let n = 0;
  const out = html.replace(/<h([2-4])(?: id="sec-\d+")?>([\s\S]*?)<\/h\1>/gi, (_m, level: string, inner: string) => {
    n += 1;
    const id = `sec-${n}`;
    const text = stripTagMarkup(inner, "").trim();
    if (text) outline.push({ id, text: text.slice(0, 80), level: Number(level) });
    return `<h${level} id="${id}">${inner}</h${level}>`;
  });
  return { html: out, outline };
}

/** An article's bodies (a web article, or a post's long X Article): its own text, and the translation when it is not Chinese. */
function articleBody(original: string, chinese: boolean, translation: string | null, translationComplete: boolean | null): { body: ItemDetail["body"]; outline: OutlineEntry[] } {
  const own = proxyBodyImages(original);
  const zh = chinese ? own : translation ? proxyBodyImages(translation) : null;
  const primary = withOutline(zh ?? own);
  return {
    outline: primary.outline,
    body: {
      zh: zh ? primary.html : null,
      original: zh && !chinese ? withOutline(own).html : chinese ? null : primary.html,
      zhKind: chinese ? "original" : zh ? "translation" : null,
      complete: chinese ? true : translationComplete ?? false,
    },
  };
}

function extractItemBody(row: BodyInputRow, post = showsPost(row) ? xView(row, false, true) : null): { body: ItemDetail["body"]; outline: OutlineEntry[] } {
  if (showsPost(row)) {
    if (row.x_article_html) {
      // A long X Article reads as an article: what the post says besides its link, then the article as
      // its author laid it out, with pictures and an outline; selected, it is in Chinese as an article is.
      const html = xArticleBody(String(row.x_post?.text ?? ""), row.x_article_html);
      return articleBody(html, isChineseText(row.x_article?.text ?? "", row.language), row.tr_html, row.tr_complete);
    }
    const text = post?.text ?? String(row.x_post?.text ?? row.body_text ?? "");
    // A post's text is sent as written. One written in Chinese is the Chinese text, as an article's own Chinese body is.
    const own = text.trim() ? textToHtml(text) : null;
    // Judged on what the author wrote, not on the 【X 长文】 mark joined to it.
    const written = row.x_article?.text ?? String(row.x_post?.text ?? row.body_text ?? "");
    const chinese = !post?.translation && !!own && isChineseText(written, row.language);
    if (post?.translation || own) {
      return {
        outline: [],
        body: {
          zh: post?.translation ? textToHtml(post.translation) : chinese ? own : null,
          original: chinese ? null : own,
          zhKind: post?.translation ? "translation" : chinese ? "original" : null,
          complete: true,
        },
      };
    }
    return { body: null, outline: [] };
  }
  if (row.body_mode === "full" && row.body_html) {
    return articleBody(withCover(row.body_html, row.cover, row.body_html), isChineseBody(row),
      row.tr_html ? withCover(row.tr_html, row.cover, row.body_html) : null, row.tr_complete);
  }
  return { body: null, outline: [] };
}

/** Public bodies for content-edition scans: one query for a batch, using the same projection as loadItemDetail. */
export async function loadItemBodiesByIds(ids: string[], now = new Date()): Promise<Map<string, { editorialLanguage: "en" | "zh"; language: string | null; body: ItemDetail["body"] }>> {
  if (!ids.length) return new Map();
  const rows = await sql<BodyInputRow[]>`
    SELECT ${ITEM_COLUMNS}, CASE WHEN p.body_mode = 'full' THEN a.x_article->>'html' END AS x_article_html,
      a.body_html, a.body_text, a.cover, tr.body_html AS tr_html, tr.complete AS tr_complete
    ${ITEM_FROM}
    WHERE p.article_id = ANY(${ids}::text[])`;
  const out = new Map<string, { editorialLanguage: "en" | "zh"; language: string | null; body: ItemDetail["body"] }>();
  for (const row of rows) {
    if (row.visibility !== "public" || row.source_mode !== "editorial" || (row.selected && (!row.visible_after || row.visible_after > now))) continue;
    out.set(row.id, { editorialLanguage: row.editorial_language ?? "zh", language: row.language, body: extractItemBody(row).body });
  }
  return out;
}

async function loadRow(id: string, now = new Date()): Promise<DetailRow | null> {
  const [row] = await sql<DetailRow[]>`
    SELECT ${ITEM_COLUMNS}, CASE WHEN p.body_mode = 'full' THEN a.x_article->>'html' END AS x_article_html,
      a.body_html, a.body_text, a.body_status, a.cover, tr.body_html AS tr_html, tr.complete AS tr_complete,
      ${topicMembership()} AS topics, ${thinPageCondition()} AS thin, ${eventPageCondition(now)} AS event_page
    ${ITEM_FROM}
    WHERE p.article_id = ${id}`;
  return row ?? null;
}

/**
 * Public detail (rules.hasItemPage): items the lists leave out (low relevance, merged duplicates, no
 * summary yet) keep a noindex page; withdrawn and hot_signal items are a 404. `language` picks the body
 * `item` carries ("zh": the Chinese text or translation when there is one, "original"); `detail` has both.
 */
export async function loadItemDetail(id: string, language: "zh" | "original" = "zh", now = new Date()): Promise<DetailResult> {
  const row = await loadRow(id, now);
  if (!row || !hasItemPage({ visibility: row.visibility, sourceMode: row.source_mode })) return { kind: "not_found" };

  const summary = toItemSummary(row);
  const post = showsPost(row) ? xView(row, false, true) : null;
  if (row.visibility === "summary-only") {
    const detail: ItemDetail = {
      ...summary,
      selected: false,
      score: null,
      category: null,
      story: null,
      reason: null,
      tags: [],
      x: null,
      readingMode: "summary-only",
      author: null,
      language: row.language,
      body: null,
      outline: [],
      relatedStories: [],
      topics: [],
      tagTopics: {},
      daily: null,
      indexable: false,
      googleNoindex: false,
      markdownAvailable: false,
      group: null,
      mentions: await mentionsIn([summary.summary]),
    };
    return { kind: "found", detail, item: siteItemDetail(detail, language === "original"), row };
  }

  const related = await sql<StoryRef[]>`
    SELECT DISTINCT st.public_id::text AS "publicId", st.title
    FROM fact_articles fa JOIN facts f ON f.id = fa.fact_id JOIN stories st ON st.id = f.story_id
    WHERE fa.article_id = ${id} AND fa.role <> 'mention' AND st.merged_into IS NULL
    ORDER BY "publicId" LIMIT 6`;

  const { body, outline } = extractItemBody(row, post);

  let group: ItemDetail["group"] = null;
  if (row.fact_id) {
    const [g] = await sql<{ public_id: string; reports: number; sources: number }[]>`
      SELECT f.public_id, count(p.article_id) AS reports, count(DISTINCT p.source_id) AS sources
      FROM facts f JOIN fact_articles fa ON fa.fact_id = f.id JOIN publications p ON p.article_id = fa.article_id
      WHERE f.id = ${row.fact_id} AND ${evidenceCondition()} AND ${listedCondition(now)}
      GROUP BY f.public_id`;
    if (g) {
      group = {
        factId: g.public_id,
        reportCount: Number(g.reports),
        additionalSourceCount: Math.max(0, Number(g.sources) - 1),
      };
    }
  }

  // The reason goes with the seat; a report yielding it points to the one holding it.
  const [sameEvent, { digest, brief, storyEditorialLanguage, ...context }, factMedia] = await Promise.all([
    seatHolders([row], now).then((m) => m.get(row.id) ?? null),
    loadContext(row, now),
    body ? Promise.resolve(null) : loadFactMedia(row, now),
  ]);
  const detail: ItemDetail = {
    ...summary,
    story: summary.story ? {
      ...summary.story,
      ...(storyEditorialLanguage ? { editorialLanguage: storyEditorialLanguage } : {}),
      ...(digest ? { digest } : {}),
      ...(brief ? { brief } : {}),
    } : null,
    ...(factMedia ? { factMedia } : {}),
    ...context,
    x: post,
    ...(sameEvent ? { reason: null, sameEvent } : {}),
    readingMode: "full",
    author: row.author,
    language: row.language,
    body,
    outline,
    relatedStories: related,
    topics: topicLinks(row.topics),
    tagTopics: tagTopics(summary.tags),
    daily: await firstDaily(id),
    indexable: row.indexable,
    googleNoindex: row.indexable && (row.thin || row.event_page),
    markdownAvailable: markdownAvailable(row),
    group,
    mentions: await mentionsIn([summary.summary]),
  };
  const item = siteItemDetail(detail, language === "original");
  const cover = /<img\b/i.test(item.body?.zh ?? item.body?.original ?? "") ? null : previewView(row, "hero");
  return { kind: "found", detail, item: cover ? { ...item, cover } : item, row };
}

/**
 * Same predicate for the export button and the export route: a public page with something to export
 * (a summary, the post where pages show it, or a full-text body).
 */
export function markdownAvailable(row: {
  visibility: string; source_mode: string; summary: string | null; body_mode: string; body_html?: string | null; channel: string; x_post: Record<string, any> | null;
}): boolean {
  if (row.visibility !== "public" || !hasItemPage({ visibility: row.visibility, sourceMode: row.source_mode })) return false;
  return !!row.summary || (showsPost(row) && (!!row.x_post?.text || !!row.x_post?.media?.length || !!row.x_post?.quoted?.text)) || (row.body_mode === "full" && !!row.body_html);
}

export async function exportMarkdown(id: string, lang: DistributionLanguage = "en"): Promise<{ filename: string; body: string } | null> {
  const found = await loadItemDetail(id);
  if (found.kind !== "found" || !markdownAvailable(found.row)) return null;
  const detail = await localizePublication(found.detail, lang);
  if (!editionReady(detail, lang)) throw new EditionUnavailableError();
  const en = lang === "en";
  const lines = [`# ${detail.title}`, "", `- ${en ? "Edition" : "语言"}: ${lang}`];
  if (detail.originalTitle) lines.push(`- ${en ? "Original title" : "原标题"}: ${detail.originalTitle}`);
  lines.push(`- ${en ? "Source" : "来源"}: ${detail.source.name}`);
  // Without a reliable date from the original, the time it was collected says so.
  lines.push(detail.publishedAt ? `- ${en ? "Published" : "发布时间"}: ${detail.publishedAt}` : `- ${en ? "Collected" : "收录时间"}: ${detail.discoveredAt}`);
  lines.push(`- ${SITE.name}: ${siteUrl(editionPath(`/items/${id}`, lang))}`);
  lines.push(`- ${en ? "Original" : "原文"}: ${detail.links.original}`, "");
  if (detail.summary) lines.push(en ? "## Summary" : "## 摘要", "", detail.summary, "");
  const brief = detail.story?.brief;
  if (brief?.benchmarks?.length) {
    lines.push(en ? "## Benchmarks" : "## Benchmark 对比", "");
    for (const bench of brief.benchmarks) {
      lines.push(`### ${bench.name}${bench.lowerIsBetter ? (en ? " (lower is better)" : "（越低越好）") : ""}`, "");
      lines.push(`| ${en ? "Model" : "模型"} | ${en ? "Score" : "结果"} |`, "| --- | --- |");
      for (const e of bench.entries) lines.push(`| ${e.model} | ${e.display ?? `${e.value}${bench.unit ?? ""}`} |`);
      if (bench.note) lines.push("", `_${bench.note}_`);
      lines.push("");
    }
  }
  if (brief?.table) {
    lines.push(`## ${brief.table.title}`, "");
    lines.push(`| ${brief.table.columns.join(" | ")} |`, `| ${brief.table.columns.map(() => "---").join(" | ")} |`);
    for (const row of brief.table.rows) lines.push(`| ${row.join(" | ")} |`);
    lines.push("");
  }
  if (detail.selected && detail.reason) lines.push(en ? "## Why it matters" : "## 推荐理由", "", detail.reason, "");
  const ready = bodyEditionReady(detail, lang);
  const html = lang === "zh" ? detail.body?.zh ?? detail.body?.original : detail.body?.original;
  if (ready && html) lines.push(en ? "## Body" : "## 正文", "", bodyToMarkdown(html, found.row.url), "");
  else if (detail.x?.text && detail.language === lang) lines.push(en ? "## Original post" : "## 原文帖子", "", detail.x.text, "");
  else if (detail.body || detail.x) lines.push(en ? "The requested body edition is not ready. Read the original at the source link above." : "所选语言的正文版本尚未就绪，请通过上方原文链接阅读。", "");
  for (const media of detail.x?.media ?? []) {
    const url = media.url.startsWith("/") ? siteUrl(media.url) : media.url;
    lines.push(media.kind === "image" ? `![${media.alt ?? ""}](${url})` : `[${en ? "Video" : "视频"}](${url})`, "");
  }
  const quoted = detail.x?.quoted;
  if (quoted?.text) {
    const originalLanguage = found.row.x_post?.quoted?.language ?? "unknown";
    const quoteId = /\/status\/(\d+)/.exec(quoted.url)?.[1];
    const [storedQuote] = lang === "zh" && quoteId
      ? await sql<{ text_hash: string; text_zh: string }[]>`SELECT text_hash,text_zh FROM quote_translations WHERE tweet_id=${quoteId}` : [];
    const translated = storedQuote?.text_hash === sha256(quoted.text) && targetLanguageProse(storedQuote.text_zh, "zh") ? storedQuote.text_zh : null;
    lines.push(en ? "## Quoted post" : "## 引用帖子", "", `${en ? "Quoted from" : "引用自"} @${quoted.handle || quoted.authorName}`, "");
    if (!translated && originalLanguage !== lang) lines.push(en
      ? `The requested quote edition is unavailable. Original quoted evidence follows (language: ${originalLanguage}).`
      : `所选语言的引用版本尚未就绪。以下为原始引用（语言：${originalLanguage}）。`, "");
    lines.push(...(translated ?? quoted.text).split("\n").map(line => `> ${line}`), "");
    if (quoted.url) lines.push(`${en ? "Quoted source" : "引用原文"}: ${quoted.url}`, "");
  }
  return { filename: `${SITE.mcpPrefix}-${id}-${lang}.md`, body: lines.join("\n").replace(/\n{3,}/g, "\n\n") };
}

/** Site reading projection: default text remains SSR, a second language has its own readable URL. */
export function siteItemDetail(detail: ItemDetail, original = false): SiteItemDetail {
  const hasTranslation = !!detail.body?.zh && detail.body.zhKind === "translation" && !!detail.body.original;
  const bodyLanguage = original && detail.body?.original ? "original" : detail.body?.zh ? "zh" : "original";
  const selectedHtml = bodyLanguage === "zh" ? detail.body?.zh : detail.body?.original;
  const { text: _text, translation: _translation, quoted, ...shown } = detail.x ?? {} as NonNullable<ItemDetail["x"]>;
  // The quoted post is set as the post's own text is (paragraphs, lists, addresses as short links).
  const x: SiteItemDetail["x"] = detail.x ? {
    ...shown,
    quoted: quoted && {
      authorName: quoted.authorName, handle: quoted.handle, url: quoted.url,
      html: textToHtml(quoted.text), translationHtml: quoted.translation ? textToHtml(quoted.translation) : null,
    },
  } : null;
  return { ...detail, x, hasTranslation, bodyLanguage,
    body: detail.body ? { ...detail.body, zh: bodyLanguage === "zh" ? detail.body.zh : null, original: bodyLanguage === "original" ? detail.body.original : null } : null,
    outline: selectedHtml ? withOutline(selectedHtml).outline : [],
  };
}
