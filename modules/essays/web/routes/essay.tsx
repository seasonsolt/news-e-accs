// An essay at /essays/<slug> and its Chinese edition at /zh/essays/<slug>: manifesto-grade full-bleed
// hero, sticky section contents with ReadingGear progress, 720px reading sanctuary, and closing stage.
// A withdrawn essay answers 410 with a page saying so; the api reads only live publications.
import { useEffect, useMemo, useRef, useState } from "react";
import { data, useLoaderData, type MetaArgs } from "react-router";
import { FEATURES } from "@aihot/industry/features";
import { SITE } from "@aihot/site";
import { ApiError, apiErrorResponse, apiGet, cachedPage } from "@aihot/web/lib/api.server";
import { localeFromMatches, translate, useLocale, useTranslate } from "@aihot/web/lib/i18n";
import { htmlLanguage, type Locale } from "@aihot/web/lib/locale";
import { Link } from "@aihot/web/lib/navigation";
import { breadcrumbLd, pageMeta, siteUrl } from "@aihot/web/lib/seo";
import { scrollBehavior, useCurrentSection } from "@aihot/web/lib/motion";
import { ReadingGear } from "@aihot/web/features/art/ReadingGear";
import { shareOrCopy } from "@aihot/web/features/item/share";
import { SubscribeCta } from "@aihot/web/features/subscribe/SubscribeCta";
import { IconCheck, IconChevronDown } from "@aihot/web/components/icons";
import { ESSAYS_PATH, type PublicEssay } from "../../contracts.ts";
import { creditHost, essayDate } from "../format.ts";
import styles from "../essays.css?url";

export { pageHeaders as headers } from "@aihot/web/lib/api.server";
export const links = () => [{ rel: "stylesheet", href: styles }];

export async function loader({ request, params }: { request: Request; params: { slug?: string } }) {
  const slug = params.slug ?? "";
  const upstream = new Headers();
  try {
    const essay = await apiGet<PublicEssay>(`/api/site/essays/${encodeURIComponent(slug)}`, { request, signal: request.signal, responseHeaders: upstream });
    return cachedPage(120, { essay, slug }, upstream);
  } catch (error) {
    if (error instanceof ApiError && error.status === 410) {
      // The web server keeps any status but 200 out of shared caches.
      return data({ essay: null, slug, expiresAt: 0 }, { status: 410 });
    }
    throw apiErrorResponse(error, { request, signal: request.signal });
  }
}

/** The page's address without the edition prefix: pageMeta and the structured data add it. */
const pagePath = (slug: string) => `${ESSAYS_PATH}/${slug}`;

function authorUrl(path: string | null, base: string): string {
  if (!path) return `${base}/about`;
  return /^https?:\/\//.test(path) ? path : `${base}${path}`;
}

function structuredData(essay: PublicEssay, locale: Locale) {
  const base = siteUrl();
  const url = `${base}${pagePath(essay.slug)}`;
  const essays = translate(locale, "长文");
  const section = essay.series?.title ?? (essay.kind === "contributed" ? translate(locale, "笔者来稿") : undefined);
  return [
    {
      "@context": "https://schema.org",
      "@type": "Article",
      headline: essay.title,
      description: essay.description,
      image: [`${base}${essay.card}`, `${base}${essay.cover.src}`],
      datePublished: essay.publishedAt,
      dateModified: essay.modifiedAt,
      author: { "@type": "Person", name: essay.author.name, url: authorUrl(essay.author.path, base) },
      publisher: { "@type": "Organization", name: SITE.organization.name, url: base, logo: `${base}/icon.png` },
      mainEntityOfPage: url,
      url,
      inLanguage: htmlLanguage(locale),
      wordCount: essay.wordCount,
      ...(section ? { articleSection: section } : {}),
    },
    breadcrumbLd([{ name: SITE.name, path: "/" }, { name: essays, path: ESSAYS_PATH }, { name: essay.title, path: pagePath(essay.slug) }]),
  ];
}

export function meta({ matches, loaderData }: MetaArgs<typeof loader>) {
  const locale = localeFromMatches(matches ?? []);
  if (!loaderData?.essay) {
    return pageMeta({ title: "这篇长文已撤下", path: pagePath(loaderData?.slug ?? ""), noindex: true, alternates: false }, locale);
  }
  const essay = loaderData.essay;
  return pageMeta({
    title: essay.title,
    description: essay.description,
    path: pagePath(essay.slug),
    type: "article",
    publishedTime: essay.publishedAt,
    modifiedTime: essay.modifiedAt,
    image: essay.card,
    jsonLd: structuredData(essay, locale),
  }, locale);
}

interface Heading {
  id: string;
  numeral: string;
  label: string;
}

const stripTags = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").trim();

/** Extracts section headings from <h2> elements without mutating the published HTML. */
function extractHeadings(rawHtml: string): Heading[] {
  const headings: Heading[] = [];
  let n = 0;
  for (const match of rawHtml.matchAll(/<h2(\s[^>]*)?>([\s\S]*?)<\/h2>/gi)) {
    n += 1;
    const attrs = match[1];
    const inner = match[2] ?? "";
    const existing = attrs && /\bid="([^"]+)"/i.exec(attrs)?.[1];
    headings.push({ id: existing || `sec-${n}`, numeral: String(n).padStart(2, "0"), label: stripTags(inner) });
  }
  return headings;
}

function readingMinutes(wordCount: number, locale: Locale): number {
  return Math.max(1, Math.round(wordCount / (locale === "zh" ? 360 : 220)));
}

function Withdrawn() {
  const tx = useTranslate();
  return (
    <div className="essay-withdrawn">
      <p className="essay-kicker"><Link to={ESSAYS_PATH}>{tx("长文")}</Link></p>
      <h1 className="essay-withdrawn-title">{tx("这篇长文已撤下")}</h1>
      <p className="essay-withdrawn-dek">{tx("作者撤下了这篇文章，它不再公开。")}</p>
      <nav className="essay-more"><Link to={ESSAYS_PATH}>{tx("全部长文")} →</Link></nav>
    </div>
  );
}

export default function EssayPage() {
  const { essay } = useLoaderData<typeof loader>();
  const tx = useTranslate();
  const locale = useLocale();
  const proseRef = useRef<HTMLDivElement>(null);
  const headings = useMemo(() => (essay ? extractHeadings(essay.html) : []), [essay]);
  const sectionIds = useMemo(() => headings.map((h) => h.id), [headings]);
  useEffect(() => {
    const root = proseRef.current;
    if (!root) return;
    root.querySelectorAll("h2").forEach((el, i) => {
      if (!el.id) el.id = `sec-${i + 1}`;
    });
  }, [essay?.html]);
  const [activeSection, goSection] = useCurrentSection(sectionIds, headings.length > 0);
  const [shared, setShared] = useState(false);
  useEffect(() => {
    if (!shared) return;
    const timer = setTimeout(() => setShared(false), 2200);
    return () => clearTimeout(timer);
  }, [shared]);

  if (!essay) return <Withdrawn />;
  const other: Locale = locale === "zh" ? "en" : "zh";
  const published = essayDate(essay.publishedAt, locale);
  const modified = essayDate(essay.modifiedAt, locale);
  const mins = readingMinutes(essay.wordCount, locale);
  const readLabel = locale === "zh" ? `约 ${mins} 分钟` : `${mins} min read`;
  const startLabel = locale === "zh" ? "开始阅读" : "Read essay";
  const contentsLabel = locale === "zh" ? "目录" : "Contents";
  const shareLabel = locale === "zh" ? "分享长文" : "Share essay";
  const copiedLabel = locale === "zh" ? "链接已复制" : "Link copied";

  const share = async () => {
    const result = await shareOrCopy(essay.title, window.location.href);
    if (result === "copied") setShared(true);
  };

  return (
    <div className="essay-page" lang={htmlLanguage(locale)}>
      <ReadingGear />
      {/* The essay's own picture is its sky, read in the evening's light in either appearance. */}
      <section className="essay-hero" data-light="evening" aria-labelledby="essay-title">
        <img
          src={essay.cover.src}
          width={essay.cover.width}
          height={essay.cover.height}
          alt={essay.cover.alt}
          fetchPriority="high"
          decoding="async"
          className="essay-hero-plate"
        />
        <div className="essay-hero-shade" aria-hidden="true" />
        <div className="essay-hero-inner">
          <p className="essay-hero-kicker">
            <Link to={ESSAYS_PATH}>{tx("长文")}</Link>
            {essay.kind === "contributed" && (
              <>
                <span aria-hidden="true"> · </span>
                <Link to={`${ESSAYS_PATH}?kind=contributed`} className="essay-kind-pill">
                  {tx("笔者来稿")}
                </Link>
              </>
            )}
            {essay.series && (
              <>
                <span aria-hidden="true"> · </span>
                <Link to={`${ESSAYS_PATH}?series=${encodeURIComponent(essay.series.slug)}`} className="essay-series-pill">
                  {essay.series.title}
                  {essay.series.order !== undefined ? ` · #${String(essay.series.order).padStart(2, "0")}` : ""}
                </Link>
              </>
            )}
            <span aria-hidden="true"> · </span>
            <time dateTime={essay.publishedAt}>{published}</time>
            {modified !== published && (
              <>
                <span aria-hidden="true"> · </span>
                <span>{tx("更新于 {0}", modified)}</span>
              </>
            )}
          </p>
          <h1 id="essay-title" className="essay-hero-title">{essay.title}</h1>
          <p className="essay-hero-dek">{essay.dek}</p>
          <div className="essay-hero-actions">
            <a
              href="#essay-content"
              onClick={(e) => {
                if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                const el = document.getElementById("essay-content");
                if (!el) return;
                e.preventDefault();
                el.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
              }}
              className="deck-button is-primary"
            >
              {startLabel}
            </a>
            <span className="essay-hero-byline">
              {tx(essay.kind === "contributed" ? "essays.contributedBy" : "essays.byline")}{" "}
              {essay.author.path ? (
                /^https?:\/\//.test(essay.author.path) ? (
                  <a href={essay.author.path} rel="noopener author" className="inline-flex min-h-11 -my-2.5 items-center lg:my-0 lg:inline lg:min-h-0">{essay.author.name}</a>
                ) : (
                  <Link to={essay.author.path} rel="author" className="inline-flex min-h-11 -my-2.5 items-center lg:my-0 lg:inline lg:min-h-0">{essay.author.name}</Link>
                )
              ) : (
                <span>{essay.author.name}</span>
              )}
              <span aria-hidden="true"> · </span>
              {readLabel}
            </span>
          </div>
          {essay.cover.credit && (
            <p className="essay-hero-credit">
              {tx("图片来源：")}<a href={essay.cover.credit} rel="noopener" className="inline-flex min-h-11 -my-2.5 items-center lg:my-0 lg:inline lg:min-h-0">{creditHost(essay.cover.credit)}</a>
            </p>
          )}
        </div>
      </section>

      <div id="essay-content" className="essay-layout">
        {headings.length > 0 && (
          <>
            <details className="disclosure group w-full rounded-card border border-line bg-surface lg:hidden">
              <summary className="flex min-h-11 items-center justify-between gap-3 px-4 py-2.5 text-[14px] font-semibold text-ink">
                <span className="flex items-center gap-2">
                  <span>{contentsLabel}</span>
                  <span className="mono text-[12px] font-normal text-ink-4">{headings.length}</span>
                </span>
                <IconChevronDown size={16} className="shrink-0 text-ink-4 transition-transform duration-200 group-open:rotate-180" />
              </summary>
              <nav aria-label={contentsLabel} className="border-t border-line-soft px-2 py-1.5">
                <ol className="divide-y divide-line-soft">
                  {headings.map((h) => {
                    const active = activeSection === h.id;
                    return (
                      <li key={h.id}>
                        <a
                          href={`#${h.id}`}
                          aria-current={active ? "location" : undefined}
                          onClick={(e) => {
                            if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                            if (!document.getElementById(h.id)) return;
                            e.preventDefault();
                            goSection(h.id);
                          }}
                          className={`tap-row flex min-h-11 items-center rounded-control px-2.5 py-2 text-[14px] leading-snug ${active ? "bg-accent-soft font-medium text-ink" : "text-ink-2 active:bg-bg-sunk"}`}
                        >
                          <span className="mono mr-2 shrink-0 text-[12px] text-ink-4">{h.numeral}</span>
                          <span className="min-w-0 flex-1">{h.label}</span>
                        </a>
                      </li>
                    );
                  })}
                </ol>
                <div className="border-t border-line-soft px-2.5 py-1">
                  <a href={essay.alternate} hrefLang={htmlLanguage(other)} lang={htmlLanguage(other)} className="inline-flex min-h-11 items-center text-[14px] font-medium text-accent underline decoration-accent/40 underline-offset-4">
                    {other === "zh" ? "阅读中文版 →" : "Read in English →"}
                  </a>
                </div>
              </nav>
            </details>
            <aside className="essay-aside hidden lg:sticky lg:top-8 lg:block lg:self-start">
              <nav aria-label={contentsLabel}>
                <p className="essay-aside-label">{contentsLabel}</p>
                <ol className="border-l border-line">
                  {headings.map((h) => {
                    const active = activeSection === h.id;
                    return (
                      <li key={h.id}>
                        <a
                          href={`#${h.id}`}
                          aria-current={active ? "location" : undefined}
                          onClick={(e) => {
                            if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                            if (!document.getElementById(h.id)) return;
                            e.preventDefault();
                            goSection(h.id);
                          }}
                          className={`-ml-px block rounded-r-mark border-l-2 py-1 pl-3 pr-2 transition-[color,border-color,background-color] duration-200 ${active ? "border-[var(--brass)] bg-accent-soft font-medium text-ink" : "border-transparent text-ink-3 hover:border-line-strong hover:text-ink"}`}
                        >
                          <span className="mono mr-1.5 text-[12px]">{h.numeral}</span>
                          {h.label}
                        </a>
                      </li>
                    );
                  })}
                </ol>
              </nav>
              <p className="essay-aside-note">
                <a href={essay.alternate} hrefLang={htmlLanguage(other)} lang={htmlLanguage(other)} className="underline decoration-accent/40 underline-offset-4 transition-colors hover:decoration-accent">
                  {other === "zh" ? "阅读中文版 →" : "Read in English →"}
                </a>
              </p>
            </aside>
          </>
        )}

        <article className="essay-article">
          {essay.kind === "contributed" && (
            <p className="essay-contributed-note">
              <strong>{tx("笔者来稿")}</strong>
              {tx("本文由 {0} 供稿，代表笔者个人工程实践与观察视角，不代表 e/acc 门户立场。", essay.author.name)}
            </p>
          )}
          <div ref={proseRef} className="essay-body" dangerouslySetInnerHTML={{ __html: essay.html }} />
          {essay.seriesNav && (() => {
            const nav = essay.seriesNav;
            const currentIdx = nav.essays.findIndex((item) => item.slug === essay.slug);
            const prev = currentIdx > 0 ? nav.essays[currentIdx - 1] : null;
            const next = currentIdx >= 0 && currentIdx < nav.essays.length - 1 ? nav.essays[currentIdx + 1] : null;
            const partNum = String(nav.order ?? (currentIdx >= 0 ? currentIdx + 1 : 1)).padStart(2, "0");
            return (
              <section className="essay-series-box" aria-label={nav.title}>
                <div className="essay-series-head">
                  <p className="essay-series-kicker">
                    {tx("系列")} · <Link to={`${ESSAYS_PATH}?series=${encodeURIComponent(nav.slug)}`}>{nav.title}</Link>
                  </p>
                  <p className="essay-series-status">
                    {nav.essays.length === 1 ? tx("第 {0} 篇 · 持续更新中", partNum) : tx("共 {0} 篇", String(nav.essays.length))}
                  </p>
                </div>
                <ol className="essay-series-list">
                  {nav.essays.map((item, idx) => {
                    const current = item.slug === essay.slug;
                    const numeral = String(item.order ?? idx + 1).padStart(2, "0");
                    return (
                      <li key={item.slug} className={`essay-series-item${current ? " is-current" : ""}`} aria-current={current ? "page" : undefined}>
                        <span className="essay-series-num">{numeral}</span>
                        {current ? (
                          <span>{item.title}</span>
                        ) : (
                          <Link to={`${ESSAYS_PATH}/${item.slug}`}>{item.title}</Link>
                        )}
                        {current && <span className="essay-series-tag">{tx("当前篇")}</span>}
                      </li>
                    );
                  })}
                </ol>
                {(prev || next) && (
                  <nav className="essay-series-pager" aria-label={nav.title}>
                    {prev && (
                      <Link to={`${ESSAYS_PATH}/${prev.slug}`}>
                        <span className="essay-series-pager-label">← {tx("上一篇")}</span>
                        <span className="essay-series-pager-title">{prev.title}</span>
                      </Link>
                    )}
                    {next && (
                      <Link to={`${ESSAYS_PATH}/${next.slug}`}>
                        <span className="essay-series-pager-label">{tx("下一篇")} →</span>
                        <span className="essay-series-pager-title">{next.title}</span>
                      </Link>
                    )}
                  </nav>
                )}
              </section>
            );
          })()}
        </article>
      </div>

      <section className="essay-closing" aria-label={essay.title}>
        <p className="essay-closing-signature">—— {essay.author.name}</p>
        {essay.author.bio && <p className="essay-closing-bio">{essay.author.bio}</p>}
        <p className="essay-disclosure">
          {tx(essay.kind === "contributed"
            ? "笔者来稿，仅代表作者本人观点；根据笔者笔记由 AI 协助整理，笔者本人修改并审定。"
            : "根据作者笔记由 AI 起草，作者修改并审定。")}
        </p>
        <nav className="essay-closing-actions" aria-label={tx("长文")}>
          <button type="button" className="essay-action-btn gap-2" onClick={share}>
            {shared && <IconCheck size={15} className="anim-swap-in text-[var(--brass-hi)]" />}
            {shared ? copiedLabel : shareLabel}
          </button>
          <a href={essay.alternate} hrefLang={htmlLanguage(other)} lang={htmlLanguage(other)} className="essay-action-btn">
            {other === "zh" ? "中文版" : "English edition"} →
          </a>
          <Link to={ESSAYS_PATH} className="essay-action-btn">{tx("全部长文")} →</Link>
          {FEATURES.eaccConcepts && <Link to="/manifesto" className="essay-action-btn">{tx("降临派宣言")} →</Link>}
        </nav>
        <div className="w-full max-w-[640px] text-left">
          <SubscribeCta source="essay_inline" sample={{ to: "/daily" }} sticky />
        </div>
      </section>
    </div>
  );
}
