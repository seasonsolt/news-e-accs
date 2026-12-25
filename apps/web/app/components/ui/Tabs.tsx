import { Link } from "../../lib/navigation";
import { useTranslate } from "../../lib/i18n";
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";

import { IntentLink } from "./IntentLink";
import { useEntrance } from "../../lib/hydration";
import { useMotionAllowed } from "../../features/motion/preferences";

/** Where each switch's thumb sat when it last left, relative to its track. */
const thumbs = new Map<string, { left: number; width: number; at: number }>();

function placeOf(el: HTMLElement) {
  const tab = el.parentElement!.getBoundingClientRect();
  const track = el.closest("[data-pill-track]")?.getBoundingClientRect();
  return { left: tab.left - (track?.left ?? 0), width: tab.width, at: Date.now() };
}

/**
 * The white thumb inside the chosen option. It is rendered in place (so it is right without
 * JavaScript) and, when the choice moves, glides over on the GPU compositor via translate3d + scaleX.
 */
function Thumb({ id }: { id: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const entrance = useEntrance();
  const motionAllowed = useMotionAllowed();
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const now = placeOf(el);
    const prev = thumbs.get(id);
    let animation: Animation | undefined;
    if (entrance && motionAllowed && prev && now.at - prev.at < 1000 && now.width > 0 && (prev.left !== now.left || prev.width !== now.width) && el.animate) {
      const spring = getComputedStyle(document.documentElement).getPropertyValue("--spring-smooth").trim() || "cubic-bezier(0.22, 1, 0.36, 1)";
      animation = el.animate(
        [
          { transform: `translate3d(${prev.left - now.left}px, 0, 0) scaleX(${prev.width / now.width})` },
          { transform: "translate3d(0, 0, 0) scaleX(1)" },
        ],
        { duration: 260, easing: spring },
      );
    }
    return () => {
      animation?.cancel();
      thumbs.set(id, placeOf(el));
    };
  }, [id, entrance, motionAllowed]);
  return <span ref={ref} className="absolute inset-0 origin-left rounded-full bg-surface shadow-[var(--shadow-thumb)] ring-1 ring-line/85 dark:bg-raised dark:ring-line-strong/70" />;
}

export interface TabItem {
  key: string;
  label: ReactNode;
  /** Link target; tabs without one call onSelect. */
  to?: string;
  prefetch?: "intent";
  replace?: boolean;
  /** Start the page it opens at the top (another page rather than another view of this one). */
  resetScroll?: boolean;
  count?: number | null;
}

const SIZES = {
  md: "h-11 px-4 text-[14px] lg:h-9",
  sm: "h-11 px-3.5 text-[13px] lg:h-8",
  xs: "h-11 px-3 text-[13px] lg:h-7",
} as const;

/**
 * The site's one switch control: a grey pill track with a white thumb that glides to the chosen
 * option. Boards, categories, sources, report kinds, page sections and language all use it, so every
 * switch looks and moves the same. Scrolls sideways when it runs out of room; `fill` spreads the
 * options evenly across the available width.
 */
export function PillTabs({
  items, active, onSelect, layoutId, size = "md", label, fill = false, className = "",
}: {
  items: TabItem[];
  active: string;
  onSelect?: (key: string) => void;
  /** Unique per control on a page, for the gliding thumb. */
  layoutId: string;
  size?: keyof typeof SIZES;
  label?: string;
  fill?: boolean;
  className?: string;
}) {
  const tx = useTranslate();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const lastActive = useRef(active);
  const links = items.some((t) => t.to);
  const Track = links ? "nav" : "div";

  // Keep edge-fade scroll affordance accurate and center active tab horizontally without affecting vertical scroll.
  useEffect(() => {
    const box = scrollerRef.current;
    if (!box || fill) return;
    const syncFade = () => {
      const max = box.scrollWidth - box.clientWidth;
      if (max <= 2) box.dataset.fade = "none";
      else if (box.scrollLeft <= 2) box.dataset.fade = "end";
      else if (box.scrollLeft >= max - 2) box.dataset.fade = "start";
      else box.dataset.fade = "both";
    };
    let frame = 0;
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; syncFade(); });
    };
    const activeEl = box.querySelector<HTMLElement>('[aria-current="page"], [aria-selected="true"]');
    if (activeEl && box.scrollWidth > box.clientWidth) {
      const boxRect = box.getBoundingClientRect();
      const elRect = activeEl.getBoundingClientRect();
      const targetLeft = elRect.left - boxRect.left + box.scrollLeft;
      const targetRight = targetLeft + elRect.width;
      const pad = 16;
      if (targetLeft < box.scrollLeft + pad) {
        box.scrollLeft = Math.max(0, targetLeft - pad);
      } else if (targetRight > box.scrollLeft + box.clientWidth - pad) {
        box.scrollLeft = Math.max(0, Math.min(targetLeft - pad, targetRight - box.clientWidth + pad));
      }
    }
    lastActive.current = active;
    syncFade();
    box.addEventListener("scroll", onScroll, { passive: true });
    const resize = new ResizeObserver(syncFade);
    resize.observe(box);
    return () => {
      cancelAnimationFrame(frame);
      box.removeEventListener("scroll", onScroll);
      resize.disconnect();
    };
  }, [active, fill, items.length]);

  const onTabKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (links || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    if (tabs.length < 2) return;
    const current = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (current < 0) return;
    e.preventDefault();
    const next = e.key === "Home" ? 0
      : e.key === "End" ? tabs.length - 1
        : (current + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    const key = items[next]?.key;
    tabs[next]?.focus();
    if (key !== undefined && key !== active) onSelect?.(key);
  };

  return (
    <div ref={scrollerRef} className={`h-scroll-strip relative ${!fill && items.length > 2 ? "scroll-fade-x" : ""} ${fill ? "w-full" : ""} ${className}`}>
      <Track
        data-pill-track=""
        aria-label={label}
        role={links ? undefined : "tablist"}
        onKeyDown={onTabKeyDown}
        className={`${fill ? "grid w-full" : "inline-flex w-max"} gap-0.5 rounded-full bg-bg-sunk p-0.5 lg:p-[3px] ring-1 ring-inset ring-line-soft dark:bg-bg-muted/65`}
        style={fill ? { gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` } : undefined}
      >
        {items.map((t) => {
          const on = t.key === active;
          const inner = (
            <>
              {on && <Thumb id={layoutId} />}
              <span className="relative inline-flex items-center gap-1">
                {typeof t.label === "string" ? tx(t.label) : t.label}
                {t.count !== undefined && t.count !== null && <span className={`num text-[0.86em] font-normal ${on ? "text-ink-3" : "text-ink-4"}`}>{t.count}</span>}
              </span>
            </>
          );
          const cls = `relative inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded-full font-medium outline-offset-1 transition-[color,transform] duration-150 ease-[var(--spring-snappy)] active:scale-[0.97] ${SIZES[size]} ${on ? "text-ink" : "text-ink-3 hover:text-ink"}`;
          const TabLink = t.prefetch === "intent" ? IntentLink : Link;
          return t.to ? (
            <TabLink key={t.key} to={t.to} replace={t.replace} preventScrollReset={!t.resetScroll} aria-current={on ? "page" : undefined} className={cls}>
              {inner}
            </TabLink>
          ) : (
            <button key={t.key} type="button" role="tab" aria-selected={on} tabIndex={on ? 0 : -1} onClick={() => onSelect?.(t.key)} className={cls}>
              {inner}
            </button>
          );
        })}
      </Track>
    </div>
  );
}
