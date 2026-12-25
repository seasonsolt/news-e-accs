import { Link } from "../../lib/navigation";
import { Text, useLocale, useTranslate } from "../../lib/i18n";

import type { HotStripEntry } from "@aihot/contracts/site";
import { IconArrowRight, IconMinus, IconTrendDown, IconTrendUp } from "../../components/icons";
import { Faces } from "../hot/Faces";
import { useAt, withAt } from "../chrono/at";

function hrefOf(e: HotStripEntry): string {
  return e.storyPublicId ? `/story/${e.storyPublicId}` : e.itemId ? `/items/${e.itemId}` : "/hot";
}

/** Where the heat is heading, as a small arrow (a "新" mark for a story new to the ranking). */
function TrendMark({ trend }: { trend: HotStripEntry["trend"] }) {
  const tx = useTranslate();
  if (trend === "up") return <IconTrendUp size={14} strokeWidth={2.2} className="text-[var(--heat)]" aria-label={tx("热度上升")} />;
  if (trend === "down") return <IconTrendDown size={14} strokeWidth={2.2} className="text-[var(--deck-faint)]" aria-label={tx("热度回落")} />;
  if (trend === "new") return <span className="rounded-full bg-[var(--heat)] px-1.5 text-[12px] font-semibold leading-4 text-[color:var(--accent-contrast)]"><Text value="新" /></span>;
  if (trend === "unknown") return null; // sources behind on collection: no comparison to show
  return <IconMinus size={14} strokeWidth={2.2} className="text-[var(--deck-faint)]" aria-label={tx("热度持平")} />;
}

const GAUGE_RANK = ["text-[var(--heat-hi)]", "text-[var(--brass-hi)]", "text-[var(--cosmos-hi)]"];

/**
 * The top of the hot ranking on the all feed, as a calm native card on phones and the broadsheet
 * pressure gauge on desktop: live dot, ranks and titles, voices (from sm), calm heat figure and trend.
 */
export function HotTopics({ entries }: { entries: HotStripEntry[] }) {
  const tx = useTranslate();
  const locale = useLocale();
  const at = useAt();
  if (entries.length === 0) return null;
  return (
    <div className="mobile-card mt-4 mb-6 lg:my-0">
      <section aria-labelledby="hot-topics" className="text-[var(--deck-ink)] lg:mb-6 lg:border-y lg:border-line-strong lg:px-6 lg:pb-2.5 lg:pt-4">
        <div className="mb-2 flex items-center justify-between gap-3 lg:mb-1.5">
          <h2 id="hot-topics" className="flex min-w-0 items-center gap-2 font-mono text-[12px] font-medium tracking-[0.04em] text-[var(--brass)] lg:tracking-[0.12em]">
            <span className="inline-flex size-2 shrink-0 rounded-full bg-[var(--heat)] shadow-[0_0_8px_var(--heat)]" aria-hidden="true" />
            <span className="truncate sm:hidden">{locale === "en" ? "Trending now" : "此刻最热"}</span>
            <span className="hidden truncate sm:inline"><Text value="压力表 · 此刻最热" /></span>
          </h2>
          <Link to={withAt("/hot", at)} className="group -my-2.5 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-end gap-1 whitespace-nowrap text-[13px] text-[var(--deck-dim)] transition-colors hover:text-[var(--brass-hi)] lg:my-0 lg:min-h-0 lg:min-w-0">
            <span className="sm:hidden"><Text value="全部" /></span>
            <span className="hidden sm:inline"><Text value="完整热点榜" /></span>
            <IconArrowRight size={13} className="transition-transform duration-200 ease-[var(--spring-snappy)] group-hover:translate-x-0.5" />
          </Link>
        </div>
        <ol className="divide-y divide-line-soft">
          {entries.slice(0, 5).map((e) => (
            <li key={e.rank}>
              <Link
                to={withAt(hrefOf(e), at)}
                className="group tap-row -mx-2 grid min-h-11 grid-cols-[24px_minmax(0,1fr)_auto] items-center gap-x-3 rounded-tile px-2 py-3 transition-colors hover:bg-bg-sunk/60 sm:grid-cols-[28px_minmax(0,1fr)_120px_72px_20px] sm:gap-x-4 lg:py-2.5"
              >
                <span className={`font-display text-[20px] italic leading-none lg:text-[24px] ${GAUGE_RANK[e.rank - 1] ?? "text-[var(--deck-dim)]"}`}>{e.rank}</span>
                <span className="line-clamp-2 min-w-0 text-[15px] font-medium leading-[1.46] text-[var(--deck-ink)] transition-colors group-hover:text-[var(--brass-hi)] lg:line-clamp-1 lg:text-[16px] lg:leading-[1.5]">{e.title}</span>
                <span className="hidden justify-end sm:flex">
                  {e.participants.length > 0 && <Faces participants={e.participants} total={e.participantCount} size={20} interactive={false} />}
                </span>
                <span className="flex items-center justify-end gap-2 sm:contents">
                  <span className="whitespace-nowrap text-right" title={tx("热度指数")}>
                    <span className="deck-figure num text-[20px] opacity-85 lg:text-[24px] lg:opacity-100">{e.heat.toFixed(1)}</span>
                  </span>
                  <span className="flex w-5 justify-center">
                    <TrendMark trend={e.trend} />
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
