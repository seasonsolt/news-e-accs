import { Text, useTranslate } from "../../lib/i18n";
// A page of reports grouped by Beijing day with lightweight time-of-day dividers (全部动态, topics, search results),
// keeping the page ground stable so scanning stays fast and never flashes between dark and light backgrounds.
import { Fragment, useMemo } from "react";
import { IntentLink } from "../../components/ui/IntentLink";
import type { FeedItemSummary } from "@aihot/contracts/site";
import { IconChevronRight } from "../../components/icons";
import { beijingDate } from "@aihot/contracts/time";
import { byBeijingDay } from "../../lib/format";
import { markRead, useReadSet } from "../../lib/local-state";
import { LIGHT_LABEL, LIGHT_SWATCH, pageLight, type PageLight } from "../sky/light.ts";
import { DayHeader, TimelineSlot } from "./Timeline";
import { FeedItem, isPeakItem, isWarmItem } from "./FeedItem";

function PeriodDivider({ light }: { light: PageLight }) {
  return (
    <li aria-hidden="true" className="flex items-center gap-2 pt-3 pb-1 text-[12px] font-medium tracking-[0.06em] text-ink-4 lg:grid lg:grid-cols-[64px_22px_minmax(0,1fr)] lg:gap-0 lg:pt-4 lg:pb-1">
      <span className="hidden lg:block" />
      <span className="flex items-center justify-center lg:justify-center">
        <span className="size-2 rounded-full ring-2 ring-bg" style={{ background: LIGHT_SWATCH[light] }} />
      </span>
      <span className="flex items-center gap-2.5 lg:pl-5">
        <Text value={LIGHT_LABEL[light]} />
        <span className="h-px flex-1 bg-line-soft" />
      </span>
    </li>
  );
}

export function DayList({ items, todayCount = null, headerAside }: { items: FeedItemSummary[]; todayCount?: number | null; headerAside?: React.ReactNode }) {
  const readSet = useReadSet();
  const today = beijingDate(Date.now());
  const days = useMemo(() => byBeijingDay(items, (it) => it.timelineAt), [items]);
  return (
    <div>
      {days.map(({ day, entries: list }, i) => {
        const periods = list.map((it) => pageLight(it.timelineAt));
        const showPeriods = new Set(periods).size >= 2;
        return (
          <section key={day} aria-label={day}>
            <DayHeader day={day} today={today} count={day === today ? todayCount : null} aside={i === 0 ? headerAside : undefined} />
            <ol className="lg:pt-2">
              {list.map((it, idx) => {
                const read = readSet.has(it.id);
                const light = periods[idx]!;
                const periodChanged = showPeriods && (idx === 0 || light !== periods[idx - 1]);
                return (
                  <Fragment key={it.id}>
                    {periodChanged && <PeriodDivider light={light} />}
                    <TimelineSlot at={it.timelineAt} peak={isPeakItem(it, null, read)} warm={isWarmItem(it, read)} read={read}>
                      <FeedItem item={it} read={read} onOpen={markRead} showTags at={it.timelineAt} foldReason />
                    </TimelineSlot>
                  </Fragment>
                );
              })}
            </ol>
          </section>
        );
      })}
    </div>
  );
}

/**
 * Numbered pages (the list stays crawlable), with previous / next at the ends. Phones show previous,
 * "2 / 50" and next as large buttons; the numbers stay in the page for crawlers.
 */
export function Pagination({ page, pageCount, href }: { page: number; pageCount: number; href: (p: number) => string }) {
  const tx = useTranslate();
  if (pageCount <= 1) return null;
  const pages = [...new Set([1, pageCount, page - 2, page - 1, page, page + 1, page + 2].filter((p) => p >= 1 && p <= pageCount))].sort((a, b) => a - b);
  const btn = "inline-flex min-w-9 items-center justify-center rounded-full px-2.5 text-[13px] transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-[var(--spring-snappy)] active:scale-[0.96]";
  return (
    <nav aria-label={tx("分页")} className="mt-7 flex flex-wrap items-center justify-center gap-3 lg:gap-1">
      {page > 1 && (
        <IntentLink to={href(page - 1)} className={`${btn} h-11 border border-line-strong bg-surface px-5 text-[14px] text-ink-2 shadow-[var(--shadow-card)] active:bg-bg-sunk lg:h-9 lg:px-3.5 lg:text-[13px] lg:text-ink-3 lg:hover:border-ink-4 lg:hover:bg-raised lg:hover:text-ink`}>
          <Text value="上一页" />
        </IntentLink>
      )}
      <span className="num px-1 text-[13px] text-ink-4 lg:hidden">
        {page} / {pageCount}
      </span>
      {pages.map((p, i) => (
        <span key={p} className="hidden items-center gap-1 lg:flex">
          {i > 0 && p - pages[i - 1]! > 1 && <span className="px-0.5 text-ink-4">…</span>}
          <IntentLink
            to={href(p)}
            aria-current={p === page ? "page" : undefined}
            className={`num ${btn} h-9 ${p === page ? "bg-ink font-semibold text-bg shadow-[var(--shadow-thumb)]" : "text-ink-3 hover:bg-bg-sunk hover:text-ink"}`}
          >
            {p}
          </IntentLink>
        </span>
      ))}
      {page < pageCount && (
        <IntentLink to={href(page + 1)} className={`${btn} h-11 gap-0.5 border border-line-strong bg-surface px-5 text-[14px] text-ink-2 shadow-[var(--shadow-card)] active:bg-bg-sunk lg:h-9 lg:px-3.5 lg:text-[13px] lg:text-ink-3 lg:hover:border-ink-4 lg:hover:bg-raised lg:hover:text-ink`}>
          <Text value="下一页" /> <IconChevronRight size={14} />
        </IntentLink>
      )}
    </nav>
  );
}
