import { Picture } from "../../components/ui/Picture";
import { contentHtmlLanguage } from "../../lib/content-language";
import { Link } from "../../lib/navigation";
import { ContentLanguage } from "../../components/ContentLanguage";
import { useLocale, useTranslate, Text } from "../../lib/i18n";
// One report in a feed. Desktop (≥ 961px): a white card beside the time rail. Phones: a compact row with
// the time in the source line, the bookmark at hand, the reason in one line and duplicate reports
// behind one button that opens a sheet. One markup, two presentations. The card is a link as a whole, so
// addresses in its text read short as plain words.
import { memo, useState } from "react";
import { shortAddresses } from "@aihot/contracts/addresses";
import { IntentLink } from "../../components/ui/IntentLink";
import { Collapse } from "../../components/ui/Presence";
import type { GroupInfo, FeedItemSummary, TimelineFilters } from "@aihot/contracts/site";
import { CATEGORY_LABELS } from "@aihot/contracts/taxonomy";
import { ITEM_COPY } from "@aihot/site";
import { IconChevronDown } from "../../components/icons";
import { SameEventBadge, SelectedBadge } from "../../components/ui/Badge";
import { ScoreLabel, shownScore, WARM_SCORE } from "../../components/ui/Score";
import { beijingTime } from "@aihot/contracts/time";
import { MediaThumbs, SourceLine, StarButton, readTone } from "./parts";
import { GroupButton, GroupSourcesPanel, GroupSourcesToggle, useGroupSources } from "./ReadingGroup";
import { QuotedLine } from "../item/QuotedPost";
import { rememberPreview } from "../item/preview";

/** Whether an item's score earns the warm ink (readers see none when the site keeps scores from them). */
export const isWarmItem = (item: Pick<FeedItemSummary, "score">, read = false) => !read && (shownScore(item.score) ?? 0) >= WARM_SCORE;

/** Whether a card stands above standard rows (high editorial score or 3+ converging sources). */
export const isPeakItem = (item: Pick<FeedItemSummary, "score">, group?: GroupInfo | null, read = false) =>
  !read && ((item.score ?? 0) >= 85 || (group?.additionalSourceCount ?? 0) >= 2);

export interface FeedItemProps {
  item: FeedItemSummary;
  group?: GroupInfo | null;
  filters?: TimelineFilters;
  read?: boolean;
  onOpen?: (id: string) => void;
  /** Show category and tags under the text (全部动态, topics, search). */
  showTags?: boolean;
  /** Show the 精选 badge on selected items (meaningful in mixed pool lists; redundant on the picks-only timeline). */
  showSelectedBadge?: boolean;
  /** The time the item sits at in its list; phones show it in the source line (desktop: on the rail). */
  at?: string;
  /** Keep the reason behind a 推荐理由 toggle (the front page's quieter list). */
  foldReason?: boolean;
}

export const FeedItem = memo(function FeedItem({ item, group, filters, read = false, onOpen, showTags = false, showSelectedBadge = true, at, foldReason = false }: FeedItemProps) {
  const tx = useTranslate();
  const locale = useLocale();
  const language = contentHtmlLanguage(item, locale) ?? "und";
  const isX = item.channel === "x" && !!item.x;
  // Native snapshots of a long feed can delay WebKit's reader commit for several seconds.
  // The main card links navigate directly, preserving their normal history and cached return.
  const open = () => {
    rememberPreview(item);
    onOpen?.(item.id);
  };
  const showSources = !!group && (group.additionalSourceCount > 0 || group.reportCount > 1);
  const groupState = useGroupSources(group, filters, item.id);
  const [reasonOpen, setReasonOpen] = useState(false);
  const hasFoldedReason = !!item.reason && foldReason;
  const tags = showTags ? item.tags.slice(0, 3) : [];
  const isPeak = isPeakItem(item, group, read);

  return (
    <article
      className={`relative min-w-0 ${
        isPeak
          ? "rounded-sheet border border-line-soft bg-surface/65 p-4 lg:rounded-none lg:border-y-0 lg:border-r-0 lg:border-l-2 lg:border-l-accent lg:bg-transparent lg:pl-5 lg:pr-4 lg:py-6 lg:shadow-[inset_0_-1px_0_var(--line-soft)] lg:transition-[background-color,translate] lg:duration-200 lg:hover:bg-[color-mix(in_srgb,var(--surface-2)_44%,transparent)] lg:group-last/slot:shadow-none"
          : "lg:rounded-card lg:px-5 lg:py-6 lg:shadow-[inset_0_-1px_0_var(--line-soft)] lg:transition-[background-color,box-shadow,translate] lg:duration-300 lg:ease-[var(--spring-snappy)] lg:group-hover/slot:translate-x-[3px] lg:hover:bg-[color-mix(in_srgb,var(--surface-2)_44%,transparent)] lg:hover:shadow-none lg:group-last/slot:shadow-none"
      }`}
      data-item-id={item.id}
    >
      {/* The picture sits beside the headline; on phones the source line runs the full width under both,
          so the bookmark never drops to a line of its own. */}
      <div className={isX ? "" : "grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 lg:grid-rows-[auto_1fr] lg:gap-x-6"}>
        <div className="min-w-0">
          <ContentLanguage content={item} />
          {isX ? (
            item.summary ? (
              <p lang={language} className={`whitespace-pre-line text-[16px] leading-[1.66] ${isPeak ? "line-clamp-3" : "line-clamp-2"} lg:leading-[1.68] lg:line-clamp-3 ${readTone(read, "text-ink")}`}>
                <IntentLink to={`/items/${item.id}`} onClick={open} className="transition-colors duration-150 group-hover/slot:text-[var(--accent)] after:absolute after:inset-0 after:content-['']">
                  {shortAddresses(item.summary)}
                </IntentLink>
              </p>
            ) : (
              <IntentLink to={`/items/${item.id}`} onClick={open} aria-label={tx("查看 {0} 的帖子", item.x!.authorName)} className="absolute inset-0" />
            )
          ) : (
            <>
              <h3 lang={language} className={`line-clamp-2 lg:line-clamp-none ${isPeak ? "text-[18px] font-bold leading-[1.38] tracking-[-0.016em] lg:text-[20px] lg:leading-[1.36] lg:tracking-[-0.02em]" : "text-[17px] font-[610] leading-[1.42] tracking-[-0.014em] lg:text-[18px] lg:leading-[1.42] lg:tracking-[-0.016em]"} ${readTone(read, "text-ink")}`}>
                <IntentLink to={`/items/${item.id}`} onClick={open} className="block transition-colors duration-150 group-hover/slot:text-[var(--accent)] after:absolute after:inset-0 after:content-['']">
                  {item.title}
                </IntentLink>
              </h3>
              {/* Mobile (<lg): only peak/featured anchors carry a 2-line summary; standard rows stay headline + quiet meta for effortless scanning. Desktop keeps full summaries on all rows. */}
              {item.summary && (
                <p
                  lang={language}
                  className={
                    isPeak
                      ? `mt-2 line-clamp-2 text-[14px] leading-[1.6] lg:line-clamp-2 lg:leading-[1.7] ${read ? "text-ink-4" : "text-ink-3"}`
                      : `mt-1.5 hidden text-[14px] leading-[1.68] lg:block lg:line-clamp-2 lg:leading-[1.68] ${read ? "text-ink-4" : "text-ink-3"}`
                  }
                >
                  {shortAddresses(item.summary)}
                </p>
              )}
            </>
          )}

          {isX && item.x!.media.length > 0 && <MediaThumbs media={item.x!.media} className="mt-2.5" />}
          {isX && item.x!.quoted?.text && <QuotedLine quoted={item.x!.quoted} />}

        </div>

        <div className={`min-w-0 ${isX ? "" : "col-span-2 row-start-2 lg:col-span-1"}`}>
          {/* Single quiet footer meta row: source · time (+ subtle score on peak/desktop), optional desktop disclosures, and bookmark. */}
          <footer className="mt-2.5 flex min-h-[22px] flex-nowrap items-center gap-x-2 text-[12px] leading-[18px] text-ink-4 lg:mt-3 lg:flex-wrap lg:gap-x-2.5 lg:gap-y-1">
            <SourceLine item={item} className={!read && isPeak ? "font-medium text-ink-3" : "text-ink-4"} />
            {at && (
              <time dateTime={at} className="mono shrink-0 text-[12px] text-ink-4 lg:hidden">
                · {beijingTime(at)}
              </time>
            )}
            {item.selected && (item.sameEvent || showSelectedBadge) && (
              <span className="hidden lg:inline-flex">
                {item.sameEvent ? <SameEventBadge /> : <SelectedBadge />}
              </span>
            )}
            <span className={isPeak ? "inline-flex shrink-0" : "hidden lg:inline-flex"}>
              <ScoreLabel score={item.score} />
            </span>
            {showSources && (
              <span className="relative z-10 hidden lg:inline-flex">
                <GroupSourcesToggle open={groupState.open} onToggle={groupState.toggle} label={groupState.label} />
              </span>
            )}
            {hasFoldedReason && (
              <button
                type="button"
                aria-expanded={reasonOpen}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setReasonOpen((v) => !v);
                }}
                className={`relative z-10 hidden items-center gap-1 rounded-full px-2 text-[12px] font-medium transition-[opacity,color,background-color,transform] duration-150 ease-[var(--spring-snappy)] active:scale-[0.98] lg:inline-flex lg:min-h-6 ${
                  reasonOpen
                    ? "bg-accent-softer text-accent-ink opacity-100"
                    : isPeak
                      ? "text-ink-4 hover:bg-bg-sunk/80 hover:text-ink-2"
                      : "text-ink-4 hover:bg-bg-sunk/80 hover:text-ink-2 lg:opacity-0 lg:focus-visible:opacity-100 lg:group-hover/slot:opacity-100"
                }`}
              >
                <Text value={ITEM_COPY.reasonLabel} />
                <IconChevronDown size={12} className={`transition-transform duration-200 ease-[var(--spring-snappy)] ${reasonOpen ? "rotate-180 text-accent-ink" : ""}`} />
              </button>
            )}
            <span className="relative z-10 ml-auto -my-[11px] -mr-3 inline-flex shrink-0 transition-opacity duration-200 lg:-my-1 lg:mr-0 lg:opacity-65 lg:focus-within:opacity-100 lg:group-hover/slot:opacity-100 lg:has-[[aria-pressed=true]]:opacity-100">
              <StarButton item={item} className="size-11 lg:size-[26px]" />
            </span>
          </footer>

          {(tags.length > 0 || (showTags && item.category)) && (
            <div className="relative z-10 mt-2 hidden flex-wrap gap-x-1 gap-y-1 text-[12px] text-ink-4 lg:flex">
              {showTags && item.category && (
                <Link to={`/all?category=${item.category}`} className="rounded-mark px-1.5 py-0.5 -ml-1.5 transition-colors hover:bg-accent-softer hover:text-accent">
                  {tx(CATEGORY_LABELS[item.category])}
                </Link>
              )}
              {tags.map((t) => (
                <Link key={t} to={`/all?tag=${encodeURIComponent(t)}`} className="rounded-mark px-1.5 py-0.5 transition-colors hover:bg-accent-softer hover:text-accent">
                  #{tx(t)}
                </Link>
              ))}
            </div>
          )}

          {item.sameEvent && (
            <p className="relative z-10 mt-2 hidden line-clamp-1 text-[13px] text-ink-4 lg:block">
              {tx("同一新闻，精选展示")}
              <Link viewTransition to={`/items/${item.sameEvent.id}`} className="text-ink-3 transition-colors hover:text-[var(--accent)]">
                {locale === "en" ? `"${item.sameEvent.title}"` : `《${item.sameEvent.title}》`}
              </Link>
            </p>
          )}
        </div>

        {/* The original page's share picture; sits cleanly beside the 2-line headline without pushing footer height. */}
        {!isX && item.cover && (
          <div className={`col-start-2 row-start-1 aspect-[4/3] w-[76px] self-start overflow-hidden rounded-tile bg-bg-sunk ring-1 ring-inset ring-line-soft lg:row-span-2 lg:aspect-[16/10] lg:w-[132px] ${read ? "opacity-70 saturate-75" : ""}`}>
            <Picture src={item.cover.url} srcSet={item.cover.srcSet} sizes="(min-width: 961px) 132px, 76px" alt="" loading="lazy" decoding="async"
              className="size-full object-cover transition-transform duration-500 ease-[var(--spring-smooth)] group-hover/slot:scale-[1.035]" />
          </div>
        )}
      </div>

      {showSources && (
        <div className="relative z-10 hidden lg:block">
          <GroupSourcesPanel open={groupState.open} others={groupState.others} loading={groupState.loading} error={groupState.error} onRetry={groupState.reload} />
        </div>
      )}
      {hasFoldedReason && (
        <div className="relative z-10 hidden lg:block">
          <Collapse open={reasonOpen}>
            <p className="mb-0.5 mt-3 rounded-tile border border-line-soft bg-well/80 px-3.5 py-2.5 text-[13px] leading-[1.72] text-note">{item.reason}</p>
          </Collapse>
        </div>
      )}
      {item.reason && !foldReason && (
        <div className="mt-2 hidden lg:mt-3 lg:block lg:border-t lg:border-line-soft lg:pt-3">
          <p className="line-clamp-1 text-[13px] leading-[1.65] text-note lg:line-clamp-none lg:leading-[1.75]"><Text value={`${ITEM_COPY.reasonLabel}：`} />{item.reason}</p>
        </div>
      )}

      {/* Phones: duplicate reports open in a sheet. */}
      {group && showSources && <GroupButton group={group} filters={filters} parentId={item.id} />}
    </article>
  );
});
