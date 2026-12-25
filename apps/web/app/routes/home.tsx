import { localePath, requestLocale } from "../lib/locale";
import { localeFromMatches, Text, useTranslate } from "../lib/i18n";
import { SITE } from "@aihot/site";
import { redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/home";
import type { ReportDetail, ReportIndexResponse, TimelineResponse } from "@aihot/contracts/site";
import { beijingAt, beijingDate } from "@aihot/contracts/time";
import { dailyEventCount } from "../features/report/format";
import { apiGet, cachedPage, loadOr404 } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { webModules } from "../site-modules";
import { filterParams, hasFeedFilters, listPath, organizationLd, pageMeta, readFilters, websiteLd } from "../lib/seo";
import { Deck } from "../components/shell/Deck";
import { IntentLink } from "../components/ui/IntentLink";
import { feedHeading } from "../features/feed/feed-heading";
import { Timeline } from "../features/feed/Timeline";
import { TodayLabel } from "../features/feed/TodayLabel";
import { HomeEssays, type EssayCard } from "../features/home/HomeEssays";
import { HomeField, type HomeDaily } from "../features/home/HomeField";
import { costReading, type CostIndex } from "@aihot/contracts/chronicle";
import { CategoryTabs, FeedSwitch, SearchField, SearchIconLink } from "../features/feed/Filters";
import { SubscribeCta } from "../features/subscribe/SubscribeCta";
import { requestAt, withAt } from "../features/chrono/at";

export { pageHeaders as headers } from "../lib/api.server";

export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const q = url.searchParams.get("q");
  // Search lives on /all; keep the parameters so old links still land on results.
  if (q && q.trim()) throw redirect(localePath(`/all${url.search}`, requestLocale(request)));
  const at = requestAt(request);
  const filters = { ...readFilters(url.searchParams), topic: null, at };
  const upstream = new Headers();
  const [data, cost, essays, daily] = await Promise.all([
    loadOr404<TimelineResponse>(listPath("/api/site/timeline", { ...filterParams(filters), at }), { responseHeaders: upstream, request, signal: request.signal }),
    // Today's figure, so a past day of the time machine goes without it; it can fail without the page.
    !at && webModules().some((m) => m.name === "indices") ? apiGet<CostIndex>("/api/site/indices/cost-of-intelligence", { request, signal: request.signal }).then(costReading).catch(() => null) : null,
    // The latest signed essays, today only (the time machine shows the site as it was); the page stands without them.
    !at && webModules().some((m) => m.name === "essays")
      ? apiGet<{ essays: EssayCard[] }>("/api/site/essays", { request, signal: request.signal }).then((r) => r.essays.slice(0, 3).map(({ slug, path, kind, title, dek, cover, series, publishedAt }) => ({ slug, path, kind, title, dek, cover, series, publishedAt }))).catch(() => null)
      : null,
    // The first screen opens the daily, so the front page and the issue agree on the lead; without one it falls back to the picks.
    // A narrowed page has the compact deck, with no lead.
    hasFeedFilters(filters) ? null : latestDaily(request, at).catch(() => null),
  ]);
  // The first screen's sky, by the hour, so requests within it get the same page.
  const now = at ? new Date(data.cards[0]?.anchorAt ?? beijingAt(at, "12:00")).getTime() : Math.floor(Date.now() / 3_600_000) * 3_600_000;
  return cachedPage(180, { data, filters, day: at ?? beijingDate(Date.now()), now, cost, essays, daily }, upstream);
}

/** The issue a reader had on the page's day (the time machine's, else the latest), as the first screen names it. */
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
  const { filters } = useLoaderData<typeof loader>();
  // Old links and the switch from /all can still narrow the picks; those pages keep the full filter row.
  return hasFeedFilters(filters) ? <NarrowedPicks /> : <FrontPage />;
}

/** The front page: one screen of wheat and stone, then straight into today's picks beside the essays and subscribe rail. */
function FrontPage() {
  const { data, filters, day, now, cost, essays, daily } = useLoaderData<typeof loader>();
  return (
    <div className="home-page pb-6">
      <HomeField heading={useTranslate()(SITE.homeHeading)} day={day} now={now} at={filters.at} cards={data.cards} daily={daily} cost={cost} />
      <div className="pt-6 lg:grid lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start lg:gap-x-12 lg:pt-10 xl:grid-cols-[minmax(0,1fr)_340px] xl:gap-x-16">
        <section className="min-w-0" aria-labelledby="home-picks-title">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <h2 id="home-picks-title" className="scroll-mt-6 sr-only"><Text value="全部精选" /></h2>
              <FeedSwitch base="/" layoutId="home-feed" />
            </div>
            <IntentLink to={withAt("/all", filters.at)} className="inline-flex min-h-11 items-center whitespace-nowrap text-[13px] font-medium text-ink-3 transition-colors hover:text-accent active:text-accent lg:min-h-0"><Text value="搜索和分类" /> →</IntentLink>
          </div>
          <Timeline initial={data} filters={data.filters} foldReasons />
        </section>
        <aside className="mt-10 flex flex-col gap-6 lg:sticky lg:top-6 lg:mt-0 lg:gap-8">
          {!!essays?.length && <HomeEssays essays={essays} />}
          <SubscribeCta source="home_button" place="aside" />
        </aside>
      </div>
    </div>
  );
}

function NarrowedPicks() {
  const tx = useTranslate();
  const { data, filters } = useLoaderData<typeof loader>();
  const heading = feedHeading(filters);
  return (
    <div className="pb-6">
      <Deck compact label={tx("精选")} kicker={<TodayLabel at={filters.at} />} title={filters.tag ? `#${filters.tag}` : tx(heading?.title ?? "精选")} description={heading && <span className="hidden lg:block">{tx(heading.note)}</span>} />
      <div className="mt-6 hidden items-center justify-between gap-4 lg:mt-8 lg:flex">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <FeedSwitch base="/" layoutId="home-feed-desk" />
          <CategoryTabs base="/" category={filters.category} channel={filters.channel} layoutId="home-cat-desk" className="min-w-0" />
        </div>
        <SearchField variant="track" keep={{ category: filters.category }} />
      </div>
      <div className="bleed mt-3 flex flex-wrap items-center gap-2 border-b border-line-soft pb-3 sm:flex-nowrap lg:hidden">
        <FeedSwitch base="/" layoutId="home-feed-mobile" />
        <div className="ml-auto sm:order-3 sm:ml-0"><SearchIconLink /></div>
        <CategoryTabs base="/" category={filters.category} channel={filters.channel} layoutId="home-cat-mobile" size="sm" className="bleed h-scroll-bleed order-3 basis-full !max-w-none min-w-0 overscroll-x-contain sm:order-2 sm:mx-0 sm:basis-auto sm:flex-1 sm:px-0" />
      </div>

      {/* Shares the exact --page-max-wide two-column rail with AI Daily on desktop while staying plain block flow on phones. */}
      <div className="pt-6 lg:pt-10 lg:grid lg:grid-cols-[minmax(0,1fr)_300px] lg:items-start lg:gap-x-14 xl:grid-cols-[minmax(0,1fr)_340px] xl:gap-x-16">
        <aside className="hidden lg:sticky lg:top-6 lg:col-start-2 lg:row-start-1 lg:block">
          <SubscribeCta source="home_button" place="aside" />
        </aside>
        <div className="min-w-0 lg:col-start-1 lg:row-start-1">
          <Timeline initial={data} filters={data.filters} foldReasons />
        </div>
      </div>
    </div>
  );
}
