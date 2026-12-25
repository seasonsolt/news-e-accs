// The essays at /essays and /zh/essays: what they are, then each published essay (cover, title, dek, date),
// newest first, and the feed. On the night ground of the menu pages, as a section of the top bar.
import { useLoaderData, type MetaArgs } from "react-router";
import { SITE } from "@aihot/site";
import { cachedPage, loadOr404 } from "@aihot/web/lib/api.server";
import { pageReuse } from "@aihot/web/lib/page-reuse";
import { localeFromMatches, translate, useLocale, useTranslate } from "@aihot/web/lib/i18n";
import { Link } from "@aihot/web/lib/navigation";
import { breadcrumbLd, pageMeta, siteUrl } from "@aihot/web/lib/seo";
import { Deck } from "@aihot/web/components/shell/Deck";
import { IconRss } from "@aihot/web/components/icons";
import { MANIFESTO_AUTHOR } from "@aihot/industry/manifesto";
import { ESSAYS_PATH, essayFeedPath, type EssayKind, type PublicEssayList } from "../../contracts.ts";
import { essayDate } from "../format.ts";

export { pageHeaders as headers } from "@aihot/web/lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: { request: Request }) {
  const upstream = new Headers();
  const list = await loadOr404<PublicEssayList>("/api/site/essays", { request, signal: request.signal, responseHeaders: upstream });
  const params = new URL(request.url).searchParams;
  const rawSeries = params.get("series")?.trim() ?? "";
  const seriesFilter = /^[a-z0-9-]+$/.test(rawSeries) ? rawSeries : null;
  const rawKind = params.get("kind")?.trim() ?? "";
  const kindFilter: EssayKind | null = rawKind === "essay" || rawKind === "contributed" ? rawKind : null;
  const kindCounts = { essay: 0, contributed: 0 };
  const seriesList: Array<{ slug: string; title: string; count: number }> = [];
  const seenSeries = new Map<string, { slug: string; title: string; count: number }>();
  for (const e of list.essays) {
    kindCounts[e.kind ?? "essay"] += 1;
    if (!e.series) continue;
    const existing = seenSeries.get(e.series.slug);
    if (existing) existing.count += 1;
    else {
      const entry = { slug: e.series.slug, title: e.series.title, count: 1 };
      seenSeries.set(e.series.slug, entry);
      seriesList.push(entry);
    }
  }
  const essays = list.essays.filter((e) =>
    (!seriesFilter || e.series?.slug === seriesFilter) && (!kindFilter || (e.kind ?? "essay") === kindFilter));
  return cachedPage(120, { essays, seriesList, seriesFilter, kindFilter, kindCounts }, upstream);
}

export function meta({ matches, loaderData }: MetaArgs<typeof loader>) {
  const locale = localeFromMatches(matches ?? []);
  const title = translate(locale, "长文与笔者来稿");
  const base = siteUrl();
  const essays = loaderData?.essays ?? [];
  const filtered = !!loaderData?.seriesFilter || !!loaderData?.kindFilter;
  const tags = pageMeta({
    title,
    description: translate(locale, "{0} 的署名长文：根据作者笔记由 AI 起草，作者修改并审定。", MANIFESTO_AUTHOR),
    path: ESSAYS_PATH,
    noindex: filtered,
    jsonLd: filtered ? undefined : [
      breadcrumbLd([{ name: SITE.name, path: "/" }, { name: translate(locale, "长文"), path: ESSAYS_PATH }]),
      // Each essay page describes itself; the list only points at them.
      ...(essays.length ? [{
        "@context": "https://schema.org",
        "@type": "ItemList",
        itemListElement: essays.map((e, i) => ({ "@type": "ListItem", position: i + 1, url: `${base}${e.path}` })),
      }] : []),
    ],
  }, locale);
  return [...tags, { tagName: "link", rel: "alternate", type: "application/rss+xml", title: `${SITE.name} — ${translate(locale, "长文")}`, href: essayFeedPath(locale) }];
}

export default function EssaysPage() {
  const { essays, seriesList, seriesFilter, kindFilter, kindCounts } = useLoaderData<typeof loader>();
  const tx = useTranslate();
  const locale = useLocale();
  const visible = essays;
  const showFilters = kindCounts.contributed > 0 || seriesList.length > 0;
  const feed = (
    <a href={essayFeedPath(locale)} className="inline-flex min-h-[44px] items-center gap-2 text-[14px] text-[color:var(--brass-hi)] hover:text-[color:var(--deck-ink)]">
      <IconRss size={16} />{tx("RSS 订阅")}
    </a>
  );
  return (
    <div className="mx-auto max-w-[960px] pb-10">
      <Deck
        compact
        label={tx("长文")}
        kicker={tx("长文")}
        title={tx("长文与笔者来稿")}
        description={<div className="hidden lg:block">
          <p>{tx("收录 e/acc 主线长文，以及一线实践者的署名来稿与行业观察，中英两版同时发布。")}</p>
          <p className="mt-2">{tx("主线长文阐述本站视角，笔者来稿仅代表作者本人观点。")}</p>
        </div>}
      >
        {feed}
      </Deck>

      {showFilters && (
        <nav aria-label={tx("系列")} className="h-scroll-bleed scroll-fade-x scrollbar-none mt-6 flex flex-nowrap items-center gap-2 overflow-x-auto overscroll-x-contain pb-1 sm:mx-0 sm:mt-8 sm:flex-wrap sm:px-0">
          <Link
            to={ESSAYS_PATH}
            aria-current={!seriesFilter && !kindFilter ? "page" : undefined}
            className={`tap-scale inline-flex min-h-11 shrink-0 items-center rounded-full border px-4 text-[13px] font-medium transition-colors lg:min-h-9 lg:px-3.5 ${!seriesFilter && !kindFilter ? "border-[color:var(--brass)] bg-accent-soft text-ink" : "border-line text-ink-3 hover:border-line-strong hover:text-ink"}`}
          >
            {tx("全部长文")}
          </Link>
          {kindCounts.contributed > 0 && (
            <>
              <Link
                to={`${ESSAYS_PATH}?kind=essay`}
                aria-current={kindFilter === "essay" && !seriesFilter ? "page" : undefined}
                className={`tap-scale inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-4 text-[13px] font-medium transition-colors lg:min-h-9 lg:px-3.5 ${kindFilter === "essay" && !seriesFilter ? "border-[color:var(--brass)] bg-accent-soft text-ink" : "border-line text-ink-3 hover:border-line-strong hover:text-ink"}`}
              >
                <span>{tx("主线长文")}</span>
                <span className="font-mono text-[12px]">{kindCounts.essay}</span>
              </Link>
              <Link
                to={`${ESSAYS_PATH}?kind=contributed`}
                aria-current={kindFilter === "contributed" && !seriesFilter ? "page" : undefined}
                className={`tap-scale inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-4 text-[13px] font-medium transition-colors lg:min-h-9 lg:px-3.5 ${kindFilter === "contributed" && !seriesFilter ? "border-accent bg-accent-soft text-ink" : "border-line text-ink-3 hover:border-line-strong hover:text-ink"}`}
              >
                <span>{tx("笔者来稿")}</span>
                <span className="font-mono text-[12px]">{kindCounts.contributed}</span>
              </Link>
            </>
          )}
          {seriesList.map((s) => {
            const active = seriesFilter === s.slug;
            return (
              <Link
                key={s.slug}
                to={`${ESSAYS_PATH}?series=${encodeURIComponent(s.slug)}`}
                aria-current={active ? "page" : undefined}
                className={`tap-scale inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-4 text-[13px] font-medium transition-colors lg:min-h-9 lg:px-3.5 ${active ? "border-[color:var(--brass)] bg-accent-soft text-ink" : "border-line text-ink-3 hover:border-line-strong hover:text-ink"}`}
              >
                <span>{s.title}</span>
                <span className="font-mono text-[12px]">{s.count}</span>
              </Link>
            );
          })}
        </nav>
      )}

      {visible.length === 0 ? (
        <div className="mt-10 rounded-panel border border-line px-6 py-12 text-center">
          <p className="text-[18px] font-semibold text-ink">
            {seriesFilter ? tx("这个系列还没有已发布的长文。") : kindFilter ? tx("这个栏目还没有已发布的文章。") : tx("还没有发布的长文。")}
          </p>
          <p className="mt-2 text-[14px] text-ink-3">
            {seriesFilter || kindFilter ? <Link to={ESSAYS_PATH} className="underline underline-offset-4 hover:text-ink">{tx("全部长文")}</Link> : tx("第一篇发布后会出现在这里；可以先订阅 RSS。")}
          </p>
        </div>
      ) : (
        <ol className="mt-6 flex flex-col gap-6 lg:mt-8 lg:block lg:divide-y lg:divide-line">
          {visible.map((e, i) => (
            <li key={e.slug}>
              <Link to={`${ESSAYS_PATH}/${e.slug}`} prefetch="intent" className="mobile-card group tap-row flex flex-col gap-3.5 sm:flex-row sm:items-start sm:gap-6 lg:gap-8 lg:py-8">
                <img
                  src={e.cover.src}
                  width={e.cover.width}
                  height={e.cover.height}
                  alt={e.cover.alt}
                  loading={i === 0 ? "eager" : "lazy"}
                  decoding="async"
                  className="aspect-video w-full shrink-0 rounded-card bg-bg-muted object-contain sm:w-[300px] min-[961px]:aspect-[16/10] min-[961px]:object-cover"
                />
                <span className="flex min-w-0 flex-col gap-2 lg:gap-3">
                  <span className="flex flex-wrap items-center gap-2 font-mono text-[12px] tracking-[0.12em] text-[color:var(--brass)]">
                    <time dateTime={e.publishedAt}>{essayDate(e.publishedAt, locale)}</time>
                    {e.kind === "contributed" && (
                      <span className="rounded-full border border-line-strong bg-accent-soft px-2.5 py-0.5 text-[12px] tracking-[0.08em] text-accent">
                        {tx("笔者来稿")}<span className="hidden lg:inline"> · {e.author.name}</span>
                      </span>
                    )}
                    {e.series && (
                      <span className="hidden rounded-full border border-line-strong bg-accent-soft px-2.5 py-0.5 text-[12px] tracking-[0.08em] text-[color:var(--brass)] lg:inline">
                        {e.series.title}{e.series.order !== undefined ? ` · #${String(e.series.order).padStart(2, "0")}` : ""}
                      </span>
                    )}
                  </span>
                  <span className={`text-[22px] leading-[1.24] text-ink transition-colors group-hover:text-accent sm:text-[26px] lg:text-[28px] lg:leading-[1.15] ${locale === "zh" ? "font-bold" : "font-display italic"}`}>{e.title}</span>
                  <span className="line-clamp-2 text-[15px] leading-relaxed text-ink-3 lg:line-clamp-none lg:text-[16px]">{e.dek}</span>
                </span>
              </Link>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
