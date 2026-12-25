// What readers, feeds, the sitemap, llms.txt and the daily letter see of the essays: only live
// publications (essay_publications), never the desk's working copy. Readers never trigger a model.
import { distributionUrl } from "@aihot/contracts/distribution";
import { sql } from "@aihot/backend/db";
import { siteUrl } from "@aihot/backend/publication/links";
import type { LetterFeature, SitemapEntry } from "@aihot/backend/modules";
import { MANIFESTO_AUTHOR } from "@aihot/industry/manifesto";
import { SITE } from "@aihot/site";
import { ESSAY_MEDIA, ESSAYS_PATH, essayFeedPath, essayPath, type EssayKind, type EssayLanguage, type PublicEssay, type PublicEssayAuthor, type PublicEssayList, type PublicEssaySeries, type PublicEssaySeriesNav, type PublicEssaySummary } from "../contracts.ts";
import { sourceEssayRows, type SourceAuthorMeta, type SourceSeriesMeta } from "./source.ts";
import type { PublishedCover, PublishedEdition } from "./store.ts";

interface LiveRow {
  slug: string;
  kind?: EssayKind;
  author?: SourceAuthorMeta | null;
  editions: Record<EssayLanguage, PublishedEdition>;
  cover: PublishedCover;
  series?: SourceSeriesMeta | null;
  mediaBase?: string;
  first_published_at: Date;
  published_at: Date;
}

const AUTHOR_PATH = "/about";

function formatAuthor(author: SourceAuthorMeta | null | undefined, language: EssayLanguage): PublicEssayAuthor {
  if (!author) return { name: MANIFESTO_AUTHOR, path: AUTHOR_PATH };
  const bio = author.bio?.[language]?.trim() || null;
  return { name: author.name, path: author.url ?? null, ...(bio ? { bio } : {}) };
}

function formatSeries(series: SourceSeriesMeta | null | undefined, language: EssayLanguage): PublicEssaySeries | null {
  if (!series) return null;
  return {
    slug: series.slug,
    title: series[language].title,
    ...(series.order !== undefined ? { order: series.order } : {}),
  };
}

function summary(row: LiveRow, language: EssayLanguage): PublicEssaySummary {
  const e = row.editions[language];
  const media = row.mediaBase ?? ESSAY_MEDIA;
  const series = formatSeries(row.series, language);
  return {
    slug: row.slug, path: essayPath(row.slug, language), kind: row.kind ?? "essay", title: e.title, dek: e.dek,
    cover: { src: `${media}/${row.cover.file}`, width: row.cover.width, height: row.cover.height, alt: row.cover.alt[language], credit: row.cover.credit },
    author: formatAuthor(row.author, language),
    ...(series ? { series } : {}),
    publishedAt: row.first_published_at.toISOString(), modifiedAt: row.published_at.toISOString(),
  };
}

async function buildSeriesNav(series: SourceSeriesMeta | null | undefined, language: EssayLanguage): Promise<PublicEssaySeriesNav | null> {
  if (!series) return null;
  const siblings = (await liveRows(200))
    .filter((r) => r.series?.slug === series.slug)
    .sort((a, b) => (a.series?.order ?? Number.MAX_SAFE_INTEGER) - (b.series?.order ?? Number.MAX_SAFE_INTEGER)
      || a.first_published_at.getTime() - b.first_published_at.getTime()
      || a.slug.localeCompare(b.slug));
  return {
    ...formatSeries(series, language)!,
    essays: siblings.map((r) => ({
      slug: r.slug,
      path: essayPath(r.slug, language),
      title: r.editions[language].title,
      ...(r.series?.order !== undefined ? { order: r.series.order } : {}),
      publishedAt: r.first_published_at.toISOString(),
    })),
  };
}

async function liveRows(limit = 200): Promise<LiveRow[]> {
  const dbRows = await sql<LiveRow[]>`SELECT slug, editions, cover, first_published_at, published_at FROM essay_publications WHERE status = 'live'
    ORDER BY first_published_at DESC, id DESC LIMIT ${limit}`;
  const seen = new Set<string>();
  const merged: LiveRow[] = [];
  for (const row of [...sourceEssayRows(), ...dbRows]) {
    if (seen.has(row.slug)) continue;
    seen.add(row.slug);
    merged.push(row);
  }
  merged.sort((a, b) => b.first_published_at.getTime() - a.first_published_at.getTime());
  return merged.slice(0, limit);
}

export async function essayList(language: EssayLanguage, limit = 200, kind?: EssayKind): Promise<PublicEssayList> {
  const rows = await liveRows(limit);
  const filtered = kind ? rows.filter((r) => (r.kind ?? "essay") === kind) : rows;
  return { essays: filtered.map((r) => summary(r, language)) };
}

export type EssayLookup = { kind: "found"; essay: PublicEssay } | { kind: "withdrawn" } | { kind: "not_found" };

export async function essayBySlug(slug: string, language: EssayLanguage): Promise<EssayLookup> {
  const source = sourceEssayRows().find((r) => r.slug === slug);
  if (source) {
    const e = source.editions[language];
    const seriesNav = await buildSeriesNav(source.series, language);
    return {
      kind: "found",
      essay: {
        ...summary(source, language), language, description: e.description, html: e.html, wordCount: e.wordCount,
        card: `${source.mediaBase}/${source.cover.card}`,
        alternate: essayPath(source.slug, language === "en" ? "zh" : "en"),
        ...(seriesNav ? { seriesNav } : {}),
      },
    };
  }
  const [row] = await sql<(LiveRow & { status: string })[]>`
    SELECT slug, status, editions, cover, first_published_at, published_at FROM essay_publications WHERE slug = ${slug}
    ORDER BY status = 'live' DESC, id DESC LIMIT 1`;
  if (!row) return { kind: "not_found" };
  if (row.status !== "live") {
    // A superseded version stands only beside a live one; without one the essay was taken down.
    return { kind: "withdrawn" };
  }
  const e = row.editions[language];
  return {
    kind: "found",
    essay: {
      ...summary(row, language), language, description: e.description, html: e.html, wordCount: e.wordCount,
      card: `${ESSAY_MEDIA}/${row.cover.card}`,
      alternate: essayPath(row.slug, language === "en" ? "zh" : "en"),
    },
  };
}

/** Whether a live essay prints this picture: only those are public. */
export async function essayFileIsPublic(file: string): Promise<boolean> {
  const [row] = await sql`SELECT 1 FROM essay_publications WHERE status = 'live' AND ${file} = ANY(files) LIMIT 1`;
  return !!row;
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

export async function essayFeed(language: EssayLanguage): Promise<string> {
  const rows = await liveRows(50);
  const zh = language === "zh";
  const title = zh ? `${SITE.name} 长文` : `${SITE.name} Essays`;
  const items = rows.map((r) => {
    const e = r.editions[language];
    const link = siteUrl(essayPath(r.slug, language));
    const author = formatAuthor(r.author, language);
    const categories = [
      ...((r.kind ?? "essay") === "contributed" ? [zh ? "笔者来稿" : "Contributed"] : []),
      ...(r.series ? [r.series[language].title] : []),
    ].map((c) => `\n      <category>${xml(c)}</category>`).join("");
    return `    <item>
      <title>${xml(e.title)}</title>
      <link>${xml(link)}</link>
      <guid isPermaLink="true">${xml(link)}</guid>
      <pubDate>${r.first_published_at.toUTCString()}</pubDate>
      <dc:creator>${xml(author.name)}</dc:creator>${categories}
      <description>${xml(e.dek)}</description>
      <content:encoded><![CDATA[${absolute(e.html).replaceAll("]]>", "]]]]><![CDATA[>")}]]></content:encoded>
    </item>`;
  }).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>${xml(title)}</title>
    <link>${xml(siteUrl(zh ? `/zh${ESSAYS_PATH}` : ESSAYS_PATH))}</link>
    <atom:link href="${xml(siteUrl(essayFeedPath(language)))}" rel="self" type="application/rss+xml"/>
    <description>${xml(zh ? `${MANIFESTO_AUTHOR} 的署名长文：根据作者笔记由 AI 起草，作者修改并审定。` : `Signed essays by ${MANIFESTO_AUTHOR}, drafted with AI from the author's notes and edited by the author.`)}</description>
    <language>${zh ? "zh-CN" : "en"}</language>
    <ttl>360</ttl>
${items}
  </channel>
</rss>
`;
}

/** Site-relative addresses in the HTML made absolute, for readers outside the site. */
function absolute(html: string): string {
  return html.replace(/(src|href)="\/(?!\/)/g, (_m, attr: string) => `${attr}="${siteUrl("/")}`);
}

/** The sitemap's essays: the index changes with each publication; an essay with its latest publication. */
export async function essaySitemapEntries(): Promise<SitemapEntry[]> {
  const rows = await liveRows(1000);
  if (!rows.length) return [];
  const latest = rows.reduce((t, r) => (r.published_at > t ? r.published_at : t), rows[0]!.published_at);
  return [
    { loc: ESSAYS_PATH, lastmod: latest, changefreq: "weekly", priority: 0.8, revision: rows.map((r) => `${r.slug}:${r.published_at.getTime()}`).join(",") },
    ...rows.map((r) => ({ loc: essayPath(r.slug, "en"), lastmod: r.published_at, changefreq: "monthly", priority: 0.8, revision: String(r.published_at.getTime()) })),
  ];
}

export async function essayLlmsLines(): Promise<string[]> {
  const rows = await liveRows(20);
  return [
    `- [Essays](${siteUrl(ESSAYS_PATH)}): signed long-form essays by ${MANIFESTO_AUTHOR}; RSS at ${siteUrl(essayFeedPath("en"))}`,
    ...rows.map((r) => `- [${r.editions.en.title}](${siteUrl(essayPath(r.slug, "en"))}): ${r.editions.en.dek}`),
  ];
}

export async function latestEssayRead(language: EssayLanguage): Promise<{ path: string; title: string; kicker: string } | null> {
  const [row] = await liveRows(1);
  if (!row) return null;
  const base = (row.kind ?? "essay") === "contributed"
    ? (language === "zh" ? "笔者来稿" : "Contributed")
    : (language === "zh" ? "最新长文" : "Latest essay");
  return {
    path: essayPath(row.slug, "en"),
    title: row.editions[language].title,
    kicker: row.series ? `${base} · ${row.series[language].title}` : base,
  };
}

/** Essays first published after `since`, for the daily letter in `language`. */
export async function essaysSince(since: Date, language: EssayLanguage): Promise<LetterFeature[]> {
  // A republished essay keeps its first date, so it is told once.
  const rows = (await liveRows(50))
    .filter((r) => r.first_published_at > since)
    .sort((a, b) => a.first_published_at.getTime() - b.first_published_at.getTime())
    .slice(0, 3);
  return rows.map((r) => {
    const base = (r.kind ?? "essay") === "contributed"
      ? (language === "zh" ? "笔者来稿" : "Contributed")
      : (language === "zh" ? "新长文" : "New essay");
    return {
      kicker: r.series ? `${base} · ${r.series[language].title}` : base,
      title: r.editions[language].title, dek: r.editions[language].dek,
      url: distributionUrl(siteUrl(essayPath(r.slug, language)), "newsletter"),
    };
  });
}
