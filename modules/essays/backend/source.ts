// Git-backed essays under site/essays/<slug>/ (essay.json + en.md + zh.md) with static media in
// apps/web/public/media/essays/<slug>/. Loaded alongside live database publications in publication.ts.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESSAY_LANGUAGES, type EssayKind, type EssayLanguage } from "../contracts.ts";
import { hasCheck, renderBody, SLUG, wordCount, type FigureImage } from "./render.ts";
import type { PublishedCover, PublishedEdition } from "./store.ts";

export interface SourceSeriesMeta {
  slug: string;
  order?: number;
  en: { title: string };
  zh: { title: string };
}

export interface SourceAuthorMeta {
  name: string;
  url?: string | null;
  bio?: Partial<Record<EssayLanguage, string>>;
}

export interface SourceEssayRow {
  slug: string;
  kind: EssayKind;
  author: SourceAuthorMeta | null;
  editions: Record<EssayLanguage, PublishedEdition>;
  cover: PublishedCover;
  series: SourceSeriesMeta | null;
  mediaBase: string;
  first_published_at: Date;
  published_at: Date;
}

interface SourceImageMeta<File = string> {
  file: File;
  motion?: Record<EssayLanguage, string>;
  width: number;
  height: number;
  alt: Record<EssayLanguage, string>;
  caption?: Partial<Record<EssayLanguage, string>>;
  credit?: string | null;
  card?: string;
}

interface SourceMeta {
  slug: string;
  kind?: EssayKind;
  author?: SourceAuthorMeta | null;
  publishedAt: string;
  modifiedAt?: string;
  series?: SourceSeriesMeta | null;
  cover: SourceImageMeta;
  figures?: Record<string, SourceImageMeta<string | Record<EssayLanguage, string>>>;
  en: { title: string; dek: string; description: string };
  zh: { title: string; dek: string; description: string };
}

const DEFAULT_DIR = fileURLToPath(new URL("../../../site/essays", import.meta.url));
let customDir: string | null | undefined;
let cached: { dir: string | null; rows: SourceEssayRow[] } | null = null;

/** Tests that assert an empty index can point source essays at null or a temp directory. */
export function setSourceEssaysDir(dir: string | null | undefined) {
  customDir = dir;
  cached = null;
}

function readOne(dir: string, slug: string): SourceEssayRow {
  if (!SLUG.test(slug)) throw new Error(`invalid source essay slug: ${slug}`);
  const meta = JSON.parse(readFileSync(path.join(dir, "essay.json"), "utf8")) as SourceMeta;
  if (meta.slug !== slug) throw new Error(`source essay slug mismatch: ${slug} vs ${meta.slug}`);
  const kind: EssayKind = meta.kind ?? "essay";
  if (kind !== "essay" && kind !== "contributed") throw new Error(`invalid source essay kind: ${String(kind)}`);
  let author: SourceAuthorMeta | null = null;
  if (meta.author) {
    const name = meta.author.name?.trim();
    if (!name) throw new Error(`source essay author requires a name: ${slug}`);
    const url = meta.author.url?.trim() || null;
    if (url && !/^https?:\/\//.test(url) && !url.startsWith("/")) {
      throw new Error(`invalid source essay author url: ${url}`);
    }
    author = {
      name,
      url,
      ...(meta.author.bio ? { bio: meta.author.bio } : {}),
    };
  }
  let series: SourceSeriesMeta | null = null;
  if (meta.series) {
    if (!SLUG.test(meta.series.slug)) throw new Error(`invalid source essay series slug: ${meta.series.slug}`);
    if (meta.series.order !== undefined && (!Number.isInteger(meta.series.order) || meta.series.order < 1)) {
      throw new Error(`invalid source essay series order: ${meta.series.order}`);
    }
    if (!meta.series.en?.title?.trim() || !meta.series.zh?.title?.trim()) {
      throw new Error(`source essay series requires both en and zh titles: ${slug}`);
    }
    series = {
      slug: meta.series.slug,
      ...(meta.series.order !== undefined ? { order: meta.series.order } : {}),
      en: { title: meta.series.en.title.trim() },
      zh: { title: meta.series.zh.title.trim() },
    };
  }
  const mediaBase = `/media/essays/${slug}`;
  const published = new Date(meta.publishedAt);
  const modified = new Date(meta.modifiedAt ?? meta.publishedAt);
  const figuresByLang = (lang: EssayLanguage): Record<string, FigureImage> => {
    const out: Record<string, FigureImage> = {};
    for (const [slot, img] of Object.entries(meta.figures ?? {})) {
      const file = typeof img.file === "string" ? img.file : img.file[lang];
      out[slot] = { file, motion: img.motion?.[lang], width: img.width, height: img.height, alt: img.alt[lang], caption: img.caption?.[lang] ?? null, credit: img.credit ?? null };
    }
    return out;
  };
  const editions = {} as Record<EssayLanguage, PublishedEdition>;
  for (const lang of ESSAY_LANGUAGES) {
    const body = readFileSync(path.join(dir, `${lang}.md`), "utf8").trim();
    const head = meta[lang];
    if (hasCheck({ ...head, body })) throw new Error(`unresolved [[check]] in source essay ${slug} (${lang})`);
    editions[lang] = {
      ...head,
      html: renderBody(body, { media: mediaBase, figures: figuresByLang(lang), language: lang }),
      wordCount: wordCount(body, lang),
    };
  }
  const cover: PublishedCover = {
    file: meta.cover.file,
    width: meta.cover.width,
    height: meta.cover.height,
    alt: meta.cover.alt,
    credit: meta.cover.credit ?? null,
    card: meta.cover.card ?? meta.cover.file,
  };
  return { slug, kind, author, editions, cover, series, mediaBase, first_published_at: published, published_at: modified };
}

export function sourceEssayRows(): SourceEssayRow[] {
  const dir = customDir === undefined ? DEFAULT_DIR : customDir;
  if (cached && cached.dir === dir) return cached.rows;
  if (!dir || !existsSync(dir)) {
    cached = { dir, rows: [] };
    return cached.rows;
  }
  const rows = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(path.join(dir, entry.name, "essay.json")))
    .map((entry) => readOne(path.join(dir, entry.name), entry.name))
    .sort((a, b) => b.first_published_at.getTime() - a.first_published_at.getTime() || a.slug.localeCompare(b.slug));
  cached = { dir, rows };
  return rows;
}
