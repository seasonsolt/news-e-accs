import { useLocale, useTranslate } from "../../lib/i18n";
// Small building blocks shared by feed items, detail pages and lists.
import { useState } from "react";
import type { FeedItemSummary, MediaView } from "@aihot/contracts/site";
import { IconBookmark } from "../../components/icons";
import { SourceAvatar } from "../../components/ui/SourceAvatar";
import { Lightbox } from "../../components/ui/Lightbox";
import { Picture } from "../../components/ui/Picture";
import { toggleStar, useIsStarred } from "../../lib/local-state";
import { ClickSpark } from "../motion/react-bits/ClickSpark";

/** The source's name, or, for X, avatar + display name + @handle. */
/** The text colour of a report: grey once this browser has opened it, so the unread ones stand out. */
export const readTone = (read: boolean, unread: string) => (read ? "text-ink-4" : unread);

export function SourceLine({ item, className = "" }: { item: Pick<FeedItemSummary, "source" | "x" | "channel">; className?: string }) {
  if (item.channel === "x" && item.x) {
    return (
      <span className={`flex min-w-0 items-center gap-1.5 ${className}`}>
        <SourceAvatar name={item.x.authorName} avatarUrl={item.x.avatarUrl} avatarSrcSet={item.x.avatarSrcSet} size={16} />
        <span className="truncate text-ink-3">{item.x.authorName}</span>
        <span className="hidden shrink-0 text-ink-4 min-[400px]:inline">@{item.x.handle}</span>
      </span>
    );
  }
  return <span className={`min-w-0 truncate ${className}`}>{item.source.name}</span>;
}

/** Up to four media thumbnails, kept small in lists (the detail page shows them larger). Videos are stills. */
export function MediaThumbs({ media, className = "" }: { media: MediaView[]; className?: string }) {
  const tx = useTranslate();
  const [index, setIndex] = useState<number | null>(null);
  const images = media.filter((m) => m.kind === "image").map((m) => ({ src: m.fullUrl ?? m.url, alt: m.alt }));
  const shown = media.slice(0, 4);
  if (shown.length === 0) return null;
  return (
    <>
    <div className={`h-scroll-strip scrollbar-none flex snap-x snap-mandatory gap-1.5 overflow-x-auto overscroll-x-contain sm:overflow-hidden ${className}`}>
      {shown.map((m) => {
        const Wrapper = m.kind === "image" ? "button" : "span";
        return (
        <Wrapper key={m.url} {...(m.kind === "image" ? { type: "button" as const, "aria-label": tx("查看图片{0}", m.alt ? `：${m.alt}` : ""), onClick: (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); setIndex(images.findIndex((image) => image.src === (m.fullUrl ?? m.url))); } } : {})} className={`group/thumb relative snap-start ${m.kind === "image" ? "z-10 cursor-zoom-in" : ""} shrink-0 overflow-hidden rounded-control bg-bg-sunk ring-1 ring-inset ring-line-soft ${shown.length === 1 ? "max-w-[240px]" : "w-[112px]"}`}>
          {m.kind === "video" && !m.poster ? (
            <span className={`block h-[112px] bg-gradient-to-br from-bg-sunk to-line-soft ${shown.length === 1 ? "" : "w-[112px]"}`}
              style={shown.length === 1 ? { width: m.width && m.height ? Math.min(240, Math.ceil(112 * m.width / m.height)) : 200 } : undefined} />
          ) : <Picture src={m.poster ?? m.url} srcSet={m.srcSet} sizes={shown.length === 1 ? `${m.width && m.height ? Math.min(240, Math.ceil(112 * m.width / m.height)) : 240}px` : "112px"} width={m.width ?? undefined} height={m.height ?? undefined} alt={m.alt ?? ""} loading="lazy" decoding="async" className={`h-[112px] object-cover transition-transform duration-300 ease-[var(--spring-smooth)] group-hover/thumb:scale-[1.03] ${shown.length === 1 ? "w-auto max-w-[240px]" : "w-[112px]"}`} />}
          {m.kind === "video" && (
            <span className="absolute inset-0 grid place-items-center" aria-hidden="true">
              <span className="grid size-8 place-items-center rounded-full bg-black/55 text-white ring-1 ring-white/20 backdrop-blur-[2px]">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" className="ml-px">
                  <path d="M7 4.5v15a1 1 0 001.5.87l13-7.5a1 1 0 000-1.74l-13-7.5A1 1 0 007 4.5z" />
                </svg>
              </span>
            </span>
          )}
        </Wrapper>
      ); })}
    </div>
    <Lightbox images={images} index={index} onIndex={setIndex} onClose={() => setIndex(null)} />
    </>
  );
}

type Starrable = Pick<FeedItemSummary, "id" | "title" | "summary" | "source" | "publishedAt" | "score" | "selected">;

/** Whether an item is in this browser's 收藏, a toggle, and a counter that bumps when it is added. */
export function useStar(item: Starrable) {
  const on = useIsStarred(item.id);
  const [pulse, setPulse] = useState(0);
  const toggle = () => {
    const added = toggleStar({
      id: item.id, title: item.title, summary: item.summary, sourceName: item.source.name,
      publishedAt: item.publishedAt, score: item.score, aiSelected: item.selected,
    });
    if (added) setPulse((p) => p + 1);
  };
  return { on, toggle, pulse };
}

/** Bookmark toggle kept in this browser (收藏): 26px, or sized by `size` or by `className`. */
export function StarButton({ item, size, className = "size-[26px]" }: { item: Starrable; size?: number; className?: string }) {
  const tx = useTranslate();
  const { on, toggle, pulse } = useStar(item);
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={on ? tx("取消收藏") : tx("收藏")}
      title={on ? tx("取消收藏") : tx("收藏")}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        toggle();
      }}
      style={size ? { width: size, height: size } : undefined}
      className={`relative z-10 inline-flex shrink-0 items-center justify-center rounded-control transition-[color,background-color,transform] duration-150 ease-[var(--spring-snappy)] active:scale-90 ${on ? "text-accent hover:bg-accent-softer" : "text-ink-4 hover:bg-bg-sunk hover:text-ink-2"} ${className}`}
    >
      <ClickSpark trigger={pulse} className="size-full">
        <span key={pulse} className={`flex ${pulse ? "anim-bump" : ""}`}>
          <IconBookmark size={size ? Math.round(size * 0.6) : 16} filled={on} />
        </span>
      </ClickSpark>
    </button>
  );
}

/** The same toggle as a pill that says what it does (收藏 / 已收藏), for a page's action row. */
export function StarPill({ item, className = "", deck = false }: { item: Starrable; className?: string; /** On a deck's dark ground. */ deck?: boolean }) {
  const locale = useLocale();
  const { on, toggle, pulse } = useStar(item);
  // "收藏" is also the name of the saved list ("Saved" in English), so the action has its own words.
  const label = locale === "en" ? (on ? "Saved" : "Save") : on ? "已收藏" : "收藏";
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={toggle}
      className={deck
        ? `deck-button min-h-11 shrink-0 gap-2 px-4 text-[14px] lg:min-h-10 ${on ? "text-[var(--brass-hi)]" : ""} ${className}`
        : `inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-[13px] font-medium transition-[color,background-color,border-color,transform] duration-150 ease-[var(--spring-snappy)] active:scale-[0.97] lg:h-8 lg:px-3 ${on ? "border-accent/40 bg-accent-soft text-accent" : "border-line-strong bg-surface text-ink-2 shadow-[var(--shadow-card)] hover:border-ink-4 hover:bg-raised hover:text-ink"} ${className}`}
    >
      <ClickSpark trigger={pulse} className="flex">
        <span key={pulse} className={`flex ${pulse ? "anim-bump" : ""}`}>
          <IconBookmark size={15} filled={on} />
        </span>
      </ClickSpark>
      {label}
    </button>
  );
}
