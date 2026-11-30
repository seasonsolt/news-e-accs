import { localePath, requestLocale } from "../lib/locale";
import { Link } from "../lib/navigation";
import { localeFromMatches, Text, useTranslate } from "../lib/i18n";
import { SITE } from "@aihot/site";
import { redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/home";
import type { ReportDetail, ReportIndexResponse, TimelineResponse } from "@aihot/contracts/site";
import { beijingDate } from "@aihot/contracts/time";
import { dailyEventCount } from "../features/report/format";
import type { ChronicleResponse, CostReading } from "@aihot/contracts/chronicle";
import { FEATURES } from "@aihot/industry/features";
import { apiGet, cachedPage, loadOr404 } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { webModules } from "../site-modules";
import { filterParams, hasFeedFilters, listPath, organizationLd, pageMeta, readFilters, websiteLd } from "../lib/seo";
import { Deck } from "../components/shell/Deck";
import { IconArrowRight, IconChevronRight, IconSearch } from "../components/icons";
import { IntentLink } from "../components/ui/IntentLink";
import { CategoryBanner } from "../features/art/CategoryBanner";
import { Timeline } from "../features/feed/Timeline";
import { HomeHero, leadCard, TodayLabel, type HomeDaily } from "../features/feed/HomeHero";
import { chronicleNow, costReading, type CostIndex } from "@aihot/contracts/chronicle";
import { CategoryTabs, FeedSwitch, SearchField, SearchIconLink } from "../features/feed/Filters";
import { SubscribeCta } from "../features/subscribe/SubscribeCta";
import { requestAt, withAt } from "../features/chrono/at";

export { pageHeaders as headers } from "../lib/api.server";

/** What the front page reads of the essays module's list (modules/essays/contracts.ts PublicEssayList). */
interface EssayCard { slug: string; path: string; title: string; dek: string; cover: { src: string; width: number; height: number; alt: string }; publishedAt: string }
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const q = url.searchParams.get("q");
  // Search lives on /all; keep the parameters so old links still land on results.
  if (q && q.trim()) throw redirect(localePath(`/all${url.search}`, requestLocale(request)));
  const at = requestAt(request);
  const filters = { ...readFilters(url.searchParams), topic: null, at };
  const upstream = new Headers();
  const [data, chronicle, cost, essays, daily] = await Promise.all([
    loadOr404<TimelineResponse>(listPath("/api/site/timeline", { ...filterParams(filters), at }), { responseHeaders: upstream, request, signal: request.signal }),
    // Like the masthead's time machine (root), the chronicle only dresses the deck: without it the deck keeps the day's lead.
    FEATURES.timeMachine ? apiGet<ChronicleResponse>("/api/site/chronicle", { request, signal: request.signal }).catch(() => null) : null,
    // Today's figure, so a past day of the time machine goes without it; like the chronicle, it can fail without the page.
    !at && webModules().some((m) => m.name === "indices") ? apiGet<CostIndex>("/api/site/indices/cost-of-intelligence", { request, signal: request.signal }).then(costReading).catch(() => null) : null,
    // The latest signed essays, today only (the time machine shows the site as it was); the page stands without them.
    !at && webModules().some((m) => m.name === "essays")
      ? apiGet<{ essays: EssayCard[] }>("/api/site/essays", { request, signal: request.signal }).then((r) => r.essays.slice(0, 3).map(({ slug, path, title, dek, cover, publishedAt }) => ({ slug, path, title, dek, cover, publishedAt }))).catch(() => null)
      : null,
    // The deck's lead is the daily's, so the front page and the issue agree on it; without one it falls back to the picks.
    // A narrowed page has the compact deck, with no lead.
    hasFeedFilters(filters) ? null : latestDaily(request, at).catch(() => null),
  ]);
  return cachedPage(60, { data, filters, day: at ?? beijingDate(Date.now()), chronicle: chronicle && chronicleNow(chronicle, at), cost, essays, daily }, upstream);
}

/** The issue a reader had on the page's day (the time machine's, else the latest), as the deck names it. */
async function latestDaily(request: Request, at: string | null): Promise<HomeDaily | null> {
  const init = { request, signal: request.signal };
  const key = at
    ? (await apiGet<{ key: string | null }>(`/api/site/reports/daily/at/${at}`, init)).key
    : (await apiGet<ReportIndexResponse>("/api/site/reports/daily", init)).items[0]?.key ?? null;
  if (!key) return null;
  const report = await apiGet<ReportDetail>(`/api/site/reports/daily/${key}`, init);
  // An issue without a lead (a quiet day) has no headline to put there.
  if (!report.lead) return null;
  return { key, title: report.lead.title, count: dailyEventCount(report), today: key === (at ?? beijingDate(Date.now())) };
}

export function meta({ matches, loaderData }: Route.MetaArgs) {
  const f = loaderData?.filters;
  // A time-machine slice stands for the live page, which is the one to index.
  const path = listPath("/", loaderData ? filterParams(loaderData.filters) : {});
  const live = path === "/" && !f?.at;
  const tags = pageMeta({ path, jsonLd: live ? [websiteLd(localeFromMatches(matches ?? [])), organizationLd()] : undefined, noindex: !!f?.at || hasFeedFilters(f) }, localeFromMatches(matches ?? []));
  // Webmaster platforms look for their verification tag on the home page only.
  if (!live) return tags;
  return [...tags, ...Object.entries(SITE.siteVerification).map(([name, content]) => ({ name, content }))];
}

export default function Home() {
  const tx = useTranslate();
  const { data, filters, day, chronicle, cost, essays, daily } = useLoaderData<typeof loader>();
  // Old links and the switch from /all can still narrow the picks; those pages keep the full filter row.
  const narrowed = !!filters.tag || !!filters.category || filters.channel !== "all";
  const hasEssays = !narrowed && !!essays && essays.length > 0;
  return (
    <div className="home-page pb-6">
      {narrowed ? (
        <Deck compact art="home-intelligence" label={tx("精选")} kicker={<TodayLabel at={filters.at} />} title={filters.tag ? `#${filters.tag}` : tx("精选")} />
      ) : (
        <HomeHero label={tx("精选")} heading={tx(SITE.homeHeading)} day={day} at={filters.at} lead={leadCard(data.cards)} daily={daily} chronicle={chronicle} cost={cost} />
      )}

      {narrowed && (
        <>
          <div className="mt-6 hidden items-center justify-between gap-4 lg:mt-8 lg:flex">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <FeedSwitch base="/" layoutId="home-feed-desk" />
              <CategoryTabs base="/" category={filters.category} channel={filters.channel} layoutId="home-cat-desk" className="min-w-0" />
            </div>
            <SearchField variant="track" keep={{ category: filters.category }} />
          </div>
          <h2 className="mt-6 font-display text-[28px] italic text-ink lg:hidden">{filters.tag ? `#${filters.tag}` : tx("最新精选")}</h2>
          <div className="-mx-4 mt-3 flex items-center gap-2 pl-4 pr-2 lg:hidden">
            <FeedSwitch base="/" layoutId="home-feed-mobile" />
            <CategoryTabs base="/" category={filters.category} channel={filters.channel} layoutId="home-cat-mobile" size="sm" className="min-w-0 flex-1" />
            <SearchIconLink />
          </div>
        </>
      )}

      {/* Shares the exact --page-max-wide two-column rail with AI Daily: feed locked to the left masthead
          edge at comfortable reading width, essays and briefing companion locked to the right edge. */}
      <div className="mt-5 grid lg:mt-7 lg:grid-cols-[minmax(0,1fr)_300px] lg:items-start lg:gap-x-12 xl:grid-cols-[minmax(0,1fr)_340px] xl:gap-x-16">
        <aside className={`order-1 lg:order-2 lg:col-start-2 lg:row-start-1 lg:sticky lg:top-6 ${hasEssays ? "mb-5 lg:mb-0" : "hidden lg:block"}`}>
          <div className="flex flex-col gap-6">
            {hasEssays && <LatestEssays essays={essays} />}
            <div className="hidden lg:block">
              <SubscribeCta source="home_button" place="aside" />
            </div>
            <HomeObservatoryLinks at={filters.at} cost={cost} />
          </div>
        </aside>

        <div className="order-2 min-w-0 lg:order-1 lg:col-start-1 lg:row-start-1">
          {!narrowed && (
            <div className="flex items-center justify-between gap-4">
              <FeedSwitch base="/" layoutId="home-feed" />
              <IntentLink
                to={withAt("/all", filters.at)}
                className="group inline-flex min-h-11 items-center gap-1.5 rounded-full border border-transparent px-3 -mr-1 text-[13.5px] font-medium text-ink-3 transition-[color,background-color,border-color,transform] duration-150 ease-[var(--spring-snappy)] hover:border-line-soft hover:bg-bg-sunk/80 hover:text-ink active:scale-[0.98] lg:min-h-9"
              >
                <IconSearch size={14} className="text-ink-4 transition-colors group-hover:text-accent" />
                <Text value="搜索和分类" />
                <IconArrowRight size={13} className="text-ink-4 transition-[color,transform] duration-200 ease-[var(--spring-snappy)] group-hover:translate-x-0.5 group-hover:text-ink" />
              </IntentLink>
            </div>
          )}
          <CategoryBanner category={filters.category} channel={filters.channel} />
          <Timeline initial={data} filters={data.filters} foldReasons />
        </div>
      </div>
    </div>
  );
}

/**
 * The latest signed essays: on phones one compact horizontal card sits directly above the picks; on desktop
 * they anchor the top of the right rail with a 16:9 lead feature card matching the site's broadsheet grid.
 */
function LatestEssays({ essays }: { essays: EssayCard[] }) {
  const tx = useTranslate();
  return (
    <section aria-labelledby="home-essays-title">
      <div className="flex items-center justify-between gap-4">
        <h2 id="home-essays-title" className="font-mono text-[11.5px] font-medium uppercase tracking-[0.14em] text-ink-3">{tx("最新长文")}</h2>
        <IntentLink
          to="/essays"
          className="group inline-flex min-h-8 items-center gap-1 rounded-full px-2.5 -mr-2 text-[13px] font-medium text-ink-3 transition-colors hover:bg-bg-sunk/70 hover:text-ink"
        >
          {tx("全部长文")}
          <span aria-hidden="true" className="inline-block text-ink-4 transition-[color,transform] duration-200 ease-[var(--spring-snappy)] group-hover:translate-x-0.5 group-hover:text-ink">→</span>
        </IntentLink>
      </div>
      <ul className="mt-2.5 flex flex-col gap-3">
        {essays.map((e, i) => (
          // Phones show the newest only, so the picks stay near the top.
          <li key={e.slug} className={i > 0 ? "max-lg:hidden" : undefined}>
            {i === 0 ? (
              <IntentLink viewTransition to={`/essays/${e.slug}`} className="card card-hover group flex items-center gap-3 p-2.5 lg:block lg:overflow-hidden lg:p-0">
                <span className="relative aspect-[4/3] w-[84px] shrink-0 overflow-hidden rounded-control bg-bg-muted ring-1 ring-inset ring-line-soft lg:block lg:aspect-[16/9] lg:w-full lg:rounded-none lg:ring-0">
                  <img src={e.cover.src} width={e.cover.width} height={e.cover.height} alt={e.cover.alt} loading="lazy" decoding="async" className="size-full object-cover transition-transform duration-500 ease-[var(--spring-smooth)] group-hover:scale-[1.03]" />
                </span>
                <span className="min-w-0 flex-1 lg:block lg:p-4">
                  <span className="line-clamp-2 block text-[14.5px] font-[640] leading-[1.42] tracking-[-0.01em] text-ink transition-colors group-hover:text-accent lg:text-[16px] lg:leading-[1.38]">{e.title}</span>
                  {e.dek && <span className="mt-1.5 hidden line-clamp-2 text-[13px] leading-[1.6] text-ink-3 lg:block">{e.dek}</span>}
                </span>
              </IntentLink>
            ) : (
              <IntentLink viewTransition to={`/essays/${e.slug}`} className="card card-hover group flex items-center gap-3 p-2.5">
                <span className="relative aspect-[4/3] w-[76px] shrink-0 overflow-hidden rounded-control bg-bg-muted ring-1 ring-inset ring-line-soft">
                  <img src={e.cover.src} width={e.cover.width} height={e.cover.height} alt={e.cover.alt} loading="lazy" decoding="async" className="size-full object-cover transition-transform duration-500 ease-[var(--spring-smooth)] group-hover:scale-[1.04]" />
                </span>
                <span className="line-clamp-2 min-w-0 text-[14px] font-[620] leading-[1.42] tracking-[-0.008em] text-ink transition-colors group-hover:text-accent">{e.title}</span>
              </IntentLink>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Quiet desktop directory at the foot of the home rail: trending, frontier, and live intelligence cost. */
function HomeObservatoryLinks({ at, cost }: { at: string | null; cost: CostReading | null }) {
  const tx = useTranslate();
  const hasIndices = webModules().some((m) => m.name === "indices");
  const hasLeaderboard = webModules().some((m) => m.name === "leaderboard");
  const links: Array<{ to: string; label: string; meta?: string }> = [
    { to: withAt("/hot", at), label: tx("热点榜") },
    ...(hasLeaderboard ? [{ to: "/frontier", label: tx("前沿榜单") }] : []),
    ...(hasIndices ? [{ to: "/index/cost-of-intelligence", label: tx("智能成本指数"), meta: cost ? `${cost.ratio}×` : undefined }] : []),
  ];
  return (
    <nav aria-label={tx("观测站")} className="hidden lg:block">
      <h2 className="border-b border-line-strong pb-2 font-mono text-[11px] font-medium uppercase tracking-[0.16em] text-ink-3">{tx("观测站")}</h2>
      <ul>
        {links.map((item) => (
          <li key={item.to}>
            <IntentLink to={item.to} className="group flex items-center justify-between gap-3 border-b border-line py-2.5 text-[13.5px] font-medium text-ink-2 transition-colors hover:text-accent">
              <span className="truncate">{item.label}</span>
              <span className="inline-flex shrink-0 items-center gap-1.5 text-ink-4">
                {item.meta && <span className="mono text-[12px] text-[var(--brass-hi)]">{item.meta}</span>}
                <IconChevronRight size={14} className="transition-transform duration-200 ease-[var(--spring-snappy)] group-hover:translate-x-0.5 group-hover:text-accent" />
              </span>
            </IntentLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
