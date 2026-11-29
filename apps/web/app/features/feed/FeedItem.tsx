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
import { ScoreLabel } from "../../components/ui/Score";
import { beijingTime } from "@aihot/contracts/time";
import { MediaThumbs, SourceLine, StarButton, readTone } from "./parts";
import { GroupButton, GroupSourcesPanel, GroupSourcesToggle, useGroupSources } from "./ReadingGroup";
import { QuotedLine } from "../item/QuotedPost";
import { rememberPreview } from "../item/preview";
import { usePhone } from "../../components/shell/screens";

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
  // Mobile WebKit can advance history while its first native snapshot leaves the old feed on screen.
  // Open the reader directly on phones; desktop cards retain their page transition.
  const viewTransition = !usePhone();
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
    <article className={`relative min-w-0 lg:card lg:card-hover lg:px-5 lg:pb-4 lg:pt-[15px] ${isPeak ? "lg:feed-card-peak" : ""}`} data-item-id={item.id}>
      <header className="flex min-h-[22px] items-center gap-1.5 text-[12px] leading-[18px] text-ink-4 lg:min-h-[18px] lg:gap-2">
        <SourceLine item={item} className={read ? "text-ink-4" : "font-medium text-ink-3"} />
        {at && (
          <time dateTime={at} className="mono shrink-0 text-[12px] text-ink-4 lg:hidden">
            · {beijingTime(at)}
          </time>
        )}
        {item.selected && (item.sameEvent || showSelectedBadge) && (
          <span className="hidden opacity-80 transition-opacity duration-200 group-hover/slot:opacity-100 lg:inline-flex">
            {item.sameEvent ? <SameEventBadge /> : <SelectedBadge />}
          </span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1 pl-2 lg:gap-1.5">
          <span className={`transition-opacity duration-200 ${isPeak ? "opacity-95" : "lg:opacity-75 lg:group-hover/slot:opacity-100"}`}>
            <ScoreLabel score={item.score} desktopLabel />
          </span>
          <span className="-my-[11px] -mr-3 inline-flex lg:-my-1 lg:mr-0">
            <StarButton item={item} className="size-11 lg:size-[26px]" />
          </span>
        </span>
      </header>

      <ContentLanguage content={item} />
      {isX ? (
        item.summary ? <p lang={language} className={`mt-1.5 whitespace-pre-line text-[15px] leading-[1.75] line-clamp-4 lg:mt-2 lg:line-clamp-3 ${readTone(read, "text-ink")}`}>
          <IntentLink viewTransition={viewTransition} to={`/items/${item.id}`} onClick={open} className="after:absolute after:inset-0 after:content-['']">
            {shortAddresses(item.summary)}
          </IntentLink>
        </p> : <IntentLink viewTransition={viewTransition} to={`/items/${item.id}`} onClick={open} aria-label={tx("查看 {0} 的帖子", item.x!.authorName)} className="absolute inset-0" />
      ) : (
        <div className="flex gap-3 lg:gap-4">
          <div className="min-w-0 flex-1">
            <h3 lang={language} className={`mt-1.5 line-clamp-2 text-[16.5px] leading-[1.48] tracking-[-0.012em] lg:mt-2 lg:line-clamp-none lg:leading-[1.46] ${isPeak ? "font-bold lg:text-[18.5px] lg:leading-[1.4] lg:tracking-[-0.018em]" : "font-[640] lg:text-[17px]"} ${readTone(read, "text-ink")}`}>
              <IntentLink viewTransition={viewTransition} to={`/items/${item.id}`} onClick={open} className="transition-colors duration-150 group-hover/slot:text-accent after:absolute after:inset-0 after:content-['']">
                {item.title}
              </IntentLink>
            </h3>
            {item.summary && <p lang={language} className={`mt-1.5 line-clamp-2 text-[14px] leading-[1.7] lg:mt-1.5 lg:line-clamp-2 lg:text-[14.5px] lg:leading-[1.7] ${read ? "text-ink-4/85" : "text-ink-3"}`}>{shortAddresses(item.summary)}</p>}
          </div>
          {/* The original page's share picture; the link over the card opens the report. */}
          {item.cover && (
            <div className={`mt-2 aspect-[4/3] w-[92px] shrink-0 self-start overflow-hidden rounded-control bg-bg-sunk ring-1 ring-inset ring-line-soft lg:mt-2 lg:aspect-[16/10] lg:w-[148px] ${read ? "opacity-75 saturate-75" : ""}`}>
              <Picture src={item.cover.url} srcSet={item.cover.srcSet} sizes="(min-width: 961px) 148px, 92px" alt="" loading="lazy" decoding="async"
                className="size-full object-cover transition-transform duration-500 ease-[var(--spring-smooth)] group-hover/slot:scale-[1.035]" />
            </div>
          )}
        </div>
      )}

      {isX && item.x!.media.length > 0 && <MediaThumbs media={item.x!.media} className="mt-2.5" />}
      {isX && item.x!.quoted?.text && <QuotedLine quoted={item.x!.quoted} />}

      {(tags.length > 0 || (showTags && item.category)) && (
        <div className="relative z-10 mt-2 hidden flex-wrap gap-x-1 gap-y-1 text-[11.5px] text-ink-4/80 transition-opacity duration-200 group-hover/slot:text-ink-4 lg:flex">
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
        <p className="relative z-10 mt-2 line-clamp-1 text-[12.5px] text-ink-4">
          {tx("同一新闻，精选展示")}
          <Link viewTransition to={`/items/${item.sameEvent.id}`} className="text-ink-3 transition-colors hover:text-accent">
            {locale === "en" ? `"${item.sameEvent.title}"` : `《${item.sameEvent.title}》`}
          </Link>
        </p>
      )}
      {(showSources || hasFoldedReason) && (
        <div className={`relative z-10 mt-2 ${!hasFoldedReason ? "hidden lg:block" : ""}`}>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            {showSources && (
              <span className="hidden lg:inline-flex">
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
                className={`inline-flex min-h-9 items-center gap-1 rounded-full px-2.5 text-[12px] font-medium transition-[color,background-color,transform] duration-150 ease-[var(--spring-snappy)] active:scale-[0.98] lg:min-h-7 ${showSources ? "-ml-2.5 lg:ml-0" : "-ml-2.5"} ${reasonOpen ? "bg-accent-softer text-accent-ink" : "text-ink-4 hover:bg-bg-sunk/80 hover:text-accent-ink"}`}
              >
                <Text value={ITEM_COPY.reasonLabel} />
                <IconChevronDown size={12.5} className={`transition-transform duration-200 ease-[var(--spring-snappy)] ${reasonOpen ? "rotate-180 text-accent-ink" : ""}`} />
              </button>
            )}
          </div>
          {showSources && (
            <div className="hidden lg:block">
              <GroupSourcesPanel open={groupState.open} others={groupState.others} loading={groupState.loading} error={groupState.error} onRetry={groupState.reload} />
            </div>
          )}
          {hasFoldedReason && (
            <Collapse open={reasonOpen}>
              <p className="mb-0.5 mt-2 rounded-tile border border-line-soft bg-well/80 px-3.5 py-2.5 text-[13px] leading-[1.72] text-note">{item.reason}</p>
            </Collapse>
          )}
        </div>
      )}
      {item.reason && !foldReason && (
        <div className="mt-1 lg:mt-3 lg:border-t lg:border-line-soft lg:pt-3">
          <p className="line-clamp-1 text-[13px] leading-[1.65] text-note lg:line-clamp-none lg:leading-[1.75]"><Text value={`${ITEM_COPY.reasonLabel}：`} />{item.reason}</p>
        </div>
      )}

      {/* Phones: duplicate reports open in a sheet. */}
      {group && showSources && <GroupButton group={group} filters={filters} parentId={item.id} />}
    </article>
  );
});
