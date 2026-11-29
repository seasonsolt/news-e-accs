import { Picture } from "../components/ui/Picture";
import { localeFromMatches, Text, translate, useLocale, useTranslate } from "../lib/i18n";
import { SEO_TITLES, subjectAfter, withSubject } from "@aihot/site";
import { useLoaderData, useRouteLoaderData } from "react-router";
import { IntentLink } from "../components/ui/IntentLink";
import { FEATURES } from "@aihot/industry/features";
import type { loader as rootLoader } from "../root";
import { Deck } from "../components/shell/Deck";
import { DeckDial } from "../features/chrono/TimeMachine";
import type { HotEntryView, HotResponse } from "@aihot/contracts/site";
import { beijingDate } from "@aihot/contracts/time";
import { shortAddresses } from "@aihot/contracts/addresses";
import { cachedPage, loadOr404, queryString } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { atLabel, requestAt } from "../features/chrono/at";
import { archiveLd, pageMeta } from "../lib/seo";
import { monthDay, monthDayTime } from "../lib/format";
import { Badge } from "../components/ui/Badge";
import { EmptyState } from "../components/ui/Page";
import { IconChevronDown, IconInfo } from "../components/icons";
import { Sparkline } from "../features/hot/Sparkline";
import { Faces } from "../features/hot/Faces";
import { Delta } from "../features/hot/Delta";
import { HotHeat, HotMotion, HotRank } from "../features/hot/HotMotion";
import { TelegraphTape } from "../features/motion/react-bits/TelegraphTape";
import { GlareHover } from "../features/motion/react-bits/GlareHover";

export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: { request: Request }) {
  const at = requestAt(request);
  return cachedPage(120, { hot: await loadOr404<HotResponse>(`/api/site/hot${queryString({ at })}`, { request, signal: request.signal }), at });
}

export function meta({ matches, loaderData }: { loaderData?: { hot: HotResponse; at: string | null }; matches?: Array<{ id: string; data?: unknown }> }) {
  const locale = localeFromMatches(matches ?? []);
  const hot = loaderData?.hot;
  const entries = hot?.entries ?? [];
  const en = locale === "en";
  // A search result answers "what is hot today" with the three events the page leads with, dated by the ranking.
  const lead = hot?.computedAt && entries.length
    ? en
      ? `${withSubject("trending")} on ${beijingDate(hot.computedAt)}: ${entries.slice(0, 3).map((e) => e.story.title).join("; ")}. `
      : `${subjectAfter(monthDay(beijingDate(hot.computedAt)), "热点")}：${entries.slice(0, 3).map((e) => e.story.title).join("；")}。`
    : "";
  const title = en ? withSubject("热点榜") : SEO_TITLES.hot;
  const about = `${subjectAfter("过去 48 小时", "圈")}讨论最多的 10 个事件：热度指数、趋势与组成热度的公开来源。`;
  return pageMeta({
    title,
    // The fixed sentence goes through the dictionary on its own; the lead is already in the page's language.
    description: `${lead}${translate(locale, about)}`,
    path: "/hot",
    image: "/og/pages/hot.png",
    noindex: !!loaderData?.at,
    jsonLd: entries.length && !loaderData?.at ? archiveLd("/hot", translate(locale, title), entries.map((e) => ({ path: `/story/${e.story.publicId}`, name: e.story.title }))) : undefined,
  }, locale);
}

const BADGES: Record<HotEntryView["badges"][number], { label: string; tone: "hot" | "accent" | "amber"; hint: string }> = {
  surge: { label: "爆", tone: "hot", hint: "讨论快速增加" },
  new: { label: "新", tone: "accent", hint: "首报 6 小时内" },
  rising: { label: "发酵中", tone: "amber", hint: "讨论仍在增加" },
};

const RANK_COLOR = ["text-rank-1", "text-rank-2", "text-rank-3"];
const rankColor = (rank: number) => RANK_COLOR[rank - 1] ?? "text-rank-rest";
const pad = (rank: number) => String(rank).padStart(2, "0");

/** "某媒体、某账号 等 4 个来源 · 7 位参与者". */
function Voices({ e }: { e: HotEntryView }) {
  const tx = useTranslate();
  const locale = useLocale();
  const names = e.sourceNames.slice(0, 2);
  return (
    <span className="min-w-0 text-[12.5px] leading-snug text-ink-4">
      {/* Lines break between the phrases, never inside one; a phrase wider than the card is cut short. */}
      <span className="inline-block max-w-full truncate whitespace-nowrap align-bottom">
        {names.length > 0 && <span className="text-ink-3">{names.join(locale === "en" ? ", " : "、")}</span>}
        {e.sourceCount > names.length ? tx(" 等 {0} 个来源", e.sourceCount) : names.length ? tx(" 报道") : tx("{0} 个来源", e.sourceCount)}
      </span>
      <span className="mx-1.5 text-line-strong">·</span>
      <span className="whitespace-nowrap">
        <span className="num">{e.participantCount}</span><Text value="位参与者" /></span>
    </span>
  );
}

function Badges({ e }: { e: HotEntryView }) {
  const tx = useTranslate();
  return e.badges.map((b) => (
    <Badge key={b} tone={BADGES[b].tone} title={tx(BADGES[b].hint)}>
      {tx(BADGES[b].label)}
    </Badge>
  ));
}

/** The whole card opens the event; the title carries the link and stretches over the card. */
function StoryLink({ e, className }: { e: HotEntryView; className: string }) {
  return (
    <IntentLink viewTransition to={`/story/${e.story.publicId}`} className={`transition-colors after:absolute after:inset-0 after:content-[''] ${className}`}>
      {e.story.title}
    </IntentLink>
  );
}

/**
 * The lead card's picture slot when the story has no picture of its own: its day of heat, drawn large
 * on a faint wash, with where it peaked. Without enough comparable hours the text takes the width.
 */
function HeatPanel({ e }: { e: HotEntryView }) {
  const tx = useTranslate();
  const seen = e.spark.filter((v): v is number => v !== null);
  const peak = Math.max(...seen);
  const peakAt = e.spark.findIndex((v) => v === peak);
  return (
    <div className="order-first flex aspect-[2/1] flex-col rounded-panel bg-well/85 p-4 ring-1 ring-inset ring-line-soft xl:order-none xl:aspect-[16/10]">
      <div className="flex items-baseline justify-between gap-2 text-[11.5px] text-ink-4">
        <span className="font-semibold tracking-[0.02em] text-ink-3"><Text value="24 小时热度" /></span>
        <span className="whitespace-nowrap">
          <Text value="峰值" />{" "}
          <span className="mono font-semibold text-ink-2">{Math.round(peak)}</span>
          {peakAt >= 0 && <span> · {peakAt === e.spark.length - 1 ? tx("当前") : tx("{0} 小时前", e.spark.length - 1 - peakAt)}</span>}
        </span>
      </div>
      <div className="relative mt-2.5 flex min-h-0 flex-1 flex-col">
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 flex flex-col justify-between py-1">
          <span className="border-t border-dashed border-line/60" />
          <span className="border-t border-dashed border-line/45" />
          <span className="border-t border-line-soft/80" />
        </div>
        <Sparkline values={e.spark} area stretch className="relative min-h-0 w-full flex-1 text-accent" />
      </div>
      <div className="mono mt-2 flex justify-between text-[10.5px] tracking-[0.04em] text-ink-4">
        <span><Text value="24 小时前" /></span>
        <span><Text value="现在" /></span>
      </div>
    </div>
  );
}

/** No. 1: the event people are talking about most, with its picture, digest, latest turn and day of heat. */
function Lead({ e }: { e: HotEntryView }) {
  const panel = !e.cover && e.spark.filter((v) => v !== null).length >= 3;
  return (
    <article className="card card-hover group relative flex flex-col overflow-hidden p-5 before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:h-[2px] before:bg-gradient-to-r before:from-rank-1/85 before:via-amber/55 before:to-transparent sm:p-6">
      <GlareHover />
      <div className="flex items-center gap-2.5">
        <span className={`mono text-[12px] font-bold tracking-[0.16em] ${rankColor(e.rank)}`}><HotRank entry={e} prefix="NO." /></span>
        {e.badges.length > 0 && <span className="h-3 w-px bg-line-strong/80" aria-hidden="true" />}
        <Badges e={e} />
        <Delta trend={e.trend} pct={e.trendPct} className="ml-auto" />
      </div>
      <div className={`mt-4 grid gap-5 ${e.cover || panel ? "xl:grid-cols-[minmax(0,1fr)_minmax(0,0.74fr)] xl:gap-7" : ""}`}>
        <div className="min-w-0">
          <h2 className="text-[22px] font-bold leading-[1.36] tracking-[-0.02em] text-ink sm:text-[24px] lg:text-[26px] lg:leading-[1.32]">
            <StoryLink e={e} className="group-hover:text-accent" />
          </h2>
          {e.summary && <p className="mt-3 line-clamp-3 text-[14px] leading-[1.75] text-ink-3">{shortAddresses(e.summary)}</p>}
        </div>
        {e.cover ? (
          <div className="order-first overflow-hidden well rounded-panel ring-1 ring-inset ring-line-soft xl:order-none">
            <Picture src={e.cover.url} srcSet={e.cover.srcSet} sizes="(min-width: 1280px) calc(28vw - 96px), (min-width: 1024px) calc(58vw - 180px), (min-width: 640px) 568px, calc(100vw - 74px)" width={e.cover.width ?? undefined} height={e.cover.height ?? undefined} alt="" loading="eager" fetchPriority="high" decoding="async" className="aspect-[16/9] size-full object-cover transition-transform duration-500 ease-[var(--spring-smooth)] group-hover:scale-[1.025] xl:aspect-[16/10]" />
          </div>
        ) : (
          panel && <HeatPanel e={e} />
        )}
      </div>
      {/* Side by side while the card is wide enough; on a narrow card the day of heat and the index
          move under the voices, to the right, instead of squeezing them into a column. */}
      <div className="mt-auto pt-5">
        <div className="flex flex-wrap items-end gap-x-6 gap-y-4 border-t border-line-soft/75 pt-4">
          <div className="min-w-0 flex-[1_1_18rem] space-y-2.5">
            {e.latest && (
              <p className="line-clamp-2 rounded-control border border-line-soft/75 bg-well/65 px-3 py-2 text-[13px] leading-[1.65] text-ink-2">
                <span className="mr-2 text-[11.5px] font-semibold tracking-[0.02em] text-accent"><Text value="最新进展" /></span>
                {e.latest}
              </p>
            )}
            {/* The voices drop under the faces when the card is too narrow for both (small phones). */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              {e.participants.length > 0 && <Faces participants={e.participants} total={e.participantCount} size={24} />}
              <Voices e={e} />
            </div>
          </div>
          <div className="flex w-full shrink-0 items-end justify-between gap-5 sm:ml-auto sm:w-auto sm:justify-end">
            {!panel && <Sparkline values={e.spark} area className="h-10 w-[140px] text-accent" />}
            <div className="text-right">
              <div className="mono text-[36px] font-semibold leading-none tracking-[-0.03em] text-ink"><HotHeat entry={e} /></div>
              <div className="mt-1 text-[11px] tracking-[0.04em] text-ink-4"><Text value="热度指数" /></div>
            </div>
          </div>
        </div>
      </div>
    </article>
  );
}

/** No. 2 and 3: the same card, smaller, without the picture. */
function Runner({ e }: { e: HotEntryView }) {
  const rim = e.rank === 2 ? "before:from-rank-2/80" : "before:from-rank-3/80";
  return (
    <article className={`card card-hover group relative flex flex-col overflow-hidden px-5 py-4 before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:h-[2px] before:bg-gradient-to-r before:to-transparent ${rim}`}>
      <GlareHover />
      <div className="flex items-center gap-2.5">
        <span className={`mono text-[12px] font-bold tracking-[0.16em] ${rankColor(e.rank)}`}><HotRank entry={e} prefix="NO." /></span>
        <Badges e={e} />
        <Delta trend={e.trend} pct={e.trendPct} className="ml-auto" />
      </div>
      <h2 className="mt-2.5 line-clamp-2 text-[16px] font-[650] leading-[1.46] tracking-[-0.012em] text-ink">
        <StoryLink e={e} className="group-hover:text-accent" />
      </h2>
      {e.summary && <p className="mt-1.5 line-clamp-2 text-[13px] leading-[1.68] text-ink-3 lg:line-clamp-1">{shortAddresses(e.summary)}</p>}
      <div className="mt-auto pt-3.5">
        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 border-t border-line-soft/65 pt-3">
          <div className="flex min-w-0 flex-col gap-1.5">
            {e.participants.length > 0 && <Faces participants={e.participants} total={e.participantCount} size={20} />}
            <span className="text-[12px] text-ink-4">
              <span className="whitespace-nowrap"><span className="num font-medium text-ink-3">{e.sourceCount}</span><Text value="个来源" /></span>
              <span className="mx-1.5 text-line-strong">·</span>
              <span className="whitespace-nowrap"><span className="num font-medium text-ink-3">{e.participantCount}</span><Text value="位参与者" /></span>
            </span>
          </div>
          <div className="flex items-end gap-3">
            <Sparkline values={e.spark} className="h-7 w-[92px] text-accent" />
            <span className="mono text-[25px] font-semibold leading-none tracking-[-0.025em] text-ink"><HotHeat entry={e} /></span>
          </div>
        </div>
      </div>
    </article>
  );
}

/** No. 4–10: a row each, with a line of the digest, faces, the day of heat and the index. */
function Row({ e }: { e: HotEntryView }) {
  const tx = useTranslate();
  return (
    <li data-hot-id={e.story.publicId} className="group relative grid grid-cols-[30px_minmax(0,1fr)] items-start gap-x-3 px-4 py-3.5 transition-colors duration-150 before:pointer-events-none before:absolute before:inset-y-2.5 before:left-0 before:w-[2px] before:rounded-full before:bg-accent before:opacity-0 before:transition-opacity hover:bg-bg-sunk/70 hover:before:opacity-100 sm:px-5 lg:grid-cols-[44px_minmax(0,1fr)_auto_104px_84px] lg:items-center lg:gap-x-6 lg:px-6 lg:py-3.5 dark:hover:bg-raised/45">
      <span className={`mono text-[16px] font-semibold leading-[24px] lg:text-[17px] ${rankColor(e.rank)}`} aria-label={tx("热度排名第 {0} 位", e.rank)}>
        <HotRank entry={e} />
      </span>
      <div className="min-w-0">
        <h3 className="text-[15px] font-[640] leading-[1.52] tracking-[-0.008em] text-ink">
          <StoryLink e={e} className="group-hover:text-accent" />
          {e.badges.length > 0 && (
            <span className="ml-2 inline-flex translate-y-[-2px] gap-1 align-middle">
              <Badges e={e} />
            </span>
          )}
        </h3>
        {e.summary && <p className="mt-0.5 line-clamp-2 text-[13px] leading-[1.65] text-ink-4 lg:line-clamp-1">{shortAddresses(e.summary)}</p>}
        <div className="mt-2 flex items-center gap-2.5 pr-24 lg:hidden">
          {e.participants.length > 0 && <Faces participants={e.participants} total={e.participantCount} size={20} />}
          <span className="text-[12px] text-ink-4">
            <span className="num">{e.sourceCount}</span><Text value="个来源" /></span>
        </div>
      </div>
      <div className="hidden items-center gap-2.5 lg:flex">
        {e.participants.length > 0 && <Faces participants={e.participants} total={e.participantCount} size={20} />}
      </div>
      <Sparkline values={e.spark} className="hidden h-7 w-[104px] text-accent lg:block" />
      <div className="absolute bottom-3.5 right-4 flex items-center gap-2 sm:right-5 lg:static lg:flex-col lg:items-end lg:gap-1">
        <span className="mono text-[17px] font-semibold leading-none tracking-[-0.02em] text-ink lg:text-[20px]"><HotHeat entry={e} /></span>
        <Delta trend={e.trend} pct={e.trendPct} />
      </div>
    </li>
  );
}

export default function HotPage() {
  const tx = useTranslate();
  const { hot, at } = useLoaderData<typeof loader>();
  const root = useRouteLoaderData<typeof rootLoader>("root");
  const [lead, ...rest] = hot.entries;
  const runners = rest.slice(0, 2);
  const others = rest.slice(2);
  return (
    <HotMotion entries={hot.entries}><div className="pb-10">
      {/* The boiler room (public/media/art) as the deck; the time machine's dial on the right. */}
      <Deck
        art="hot"
        label={tx("热点榜")}
        kicker={
          <><Text value="热点榜 ·" />{at ? tx("截至 {0}", atLabel(at)) : tx("过去 {0} 小时", hot.windowHours)}
            {hot.computedAt && <> · <span className="num">{tx(monthDayTime(hot.computedAt))}</span><Text value="更新" /></>}
          </>
        }
        title={tx("此刻温度最高")}
        description={tx("{0} 小时内每个独立来源只算一次，热度每 24 小时减半。排在前面的，是真正有很多人在说的 {1} 件事。", hot.windowHours, hot.entries.length || 10)}
        aside={FEATURES.timeMachine && <DeckDial bounds={root?.timeBounds ?? null} />}
      />
      <div className="h-5" />

      {!at && <TelegraphTape entries={hot.entries} />}

      {!lead ? (
        <div className="card rounded-sheet">
          {at ? (
            <EmptyState title={tx("这一天的热点榜没有存档")}><Text value="热点榜从开站起保留最近 30 天的每一次计算，更早的每天留一份；这一天不在其中。" /></EmptyState>
          ) : (
            <EmptyState title={tx("暂时没有热点")}><Text value="还没有足够多来源共同讨论的事件。" /></EmptyState>
          )}
        </div>
      ) : (
        <>
          <section aria-label={tx("热度前三")} className="grid grid-cols-1 gap-3 lg:grid-cols-12 lg:gap-4">
            <div data-hot-id={lead.story.publicId} className="grid grid-cols-1 lg:col-span-7 lg:row-span-2 xl:col-span-8">
              <Lead e={lead} />
            </div>
            {runners.map((e) => (
              <div key={e.story.publicId} data-hot-id={e.story.publicId} className="grid grid-cols-1 lg:col-span-5 xl:col-span-4">
                <Runner e={e} />
              </div>
            ))}
          </section>

          {others.length > 0 && (
            <section aria-label={tx("其余热点")} className="mt-6 lg:mt-7">
              <div className="mb-3 flex items-baseline justify-between px-1">
                <h2 className="inline-flex items-baseline gap-2 text-[15px] font-semibold text-ink">
                  <Text value="继续看" />
                  <span className="mono text-[12px] font-normal tracking-[0.04em] text-ink-4">No.{pad(others[0]!.rank)}–{pad(others[others.length - 1]!.rank)}</span>
                </h2>
                <span className="hidden text-[12px] text-ink-4 lg:block"><Text value="参与者 · 24 小时走势 · 热度指数" /></span>
              </div>
              <ol className="card divide-y divide-line-soft overflow-hidden">
                {others.map((e) => (
                  <Row key={e.story.publicId} e={e} />
                ))}
              </ol>
            </section>
          )}
        </>
      )}

      <details id="hot-method" className="disclosure group/method mt-8 scroll-mt-[calc(var(--bar-h)+16px)] text-[12px] text-ink-4">
        <summary className="flex items-center gap-1.5 py-1 transition-colors hover:text-ink-2">
          <IconInfo size={15} /><Text value="热度是怎么算的？" /><span className="ml-auto inline-flex items-center gap-0.5">
            <span className="group-open/method:hidden"><Text value="了解榜单" /></span>
            <span className="hidden group-open/method:inline"><Text value="收起" /></span>
            <IconChevronDown size={13} className="transition-transform duration-200 group-open/method:rotate-180" />
          </span>
        </summary>
        <div className="max-w-[760px] space-y-2 pb-2 pl-[21px] pt-2 leading-[1.75] text-ink-3">
          <p><Text value="热度来自参与同一事件的独立账号与机构，重复采集只算一次，并按 24 小时半衰期衰减。它衡量讨论活跃程度，不是报道质量评分。" /></p>
          <p><Text value="榜单统计过去 48 小时。趋势只比较持续覆盖的同一组信源；它反映我们的监测范围，不代表全网人数。缺少可比历史时，不展示趋势线。" /></p>
          <p><Text value="信源名单只展示可公开阅读的报道来源；讨论参与者还包括只计入热度的账号与机构。同一机构的多个渠道可能合并计数，因此参与者不一定多于信源数。点击事件可查看各方报道与观点。" /></p>
          <dl className="flex flex-wrap gap-x-5 gap-y-1.5 pt-1">
            {Object.values(BADGES).map((b) => (
              <div key={b.label} className="flex items-center gap-1.5">
                <dt>
                  <Badge tone={b.tone}><Text value={b.label} /></Badge>
                </dt>
                <dd><Text value={b.hint} /></dd>
              </div>
            ))}
          </dl>
        </div>
      </details>
    </div></HotMotion>
  );
}
