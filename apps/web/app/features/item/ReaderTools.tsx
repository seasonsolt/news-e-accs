// Phones: the article's own bottom toolbar in place of the tab bar — 收藏,
// 目录 for long reads (components/ui/OutlineSheet), 分享 and 原文 — sliding away while reading down and
// back on the way up or at the end; and the sheet of the article's further actions.
import { useEffect, useState, type ReactNode } from "react";
import { Sheet } from "../../components/ui/Sheet";
import { IconBookmark, IconExternal, IconList, IconShare } from "../../components/icons";
import { useStar } from "../feed/parts";
import { useTranslate } from "../../lib/i18n";
import type { FeedItemSummary } from "@aihot/contracts/site";

type Starrable = Pick<FeedItemSummary, "id" | "title" | "summary" | "source" | "publishedAt" | "score" | "selected">;

/** True while the reader is scrolling down through the page (not near its top or end). */
function useReadingDown(): boolean {
  const [down, setDown] = useState(false);
  useEffect(() => {
    let last = window.scrollY;
    let frame = 0;
    const update = () => {
      frame = 0;
      const y = window.scrollY;
      const end = document.documentElement.scrollHeight - window.innerHeight;
      if (y < 80 || y > end - 120) {
        setDown(false);
        last = y;
      } else if (Math.abs(y - last) > 6) {
        setDown(y > last);
        last = y;
      }
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
    };
  }, []);
  return down;
}

function Tool({ icon, label, onClick, href, pressed }: { icon: ReactNode; label: string; onClick?: () => void; href?: string; pressed?: boolean }) {
  const tx = useTranslate();
  const cls = `relative flex flex-col items-center justify-center gap-[2px] text-[10.5px] transition-[color,transform,opacity] duration-150 ease-[var(--spring-snappy)] active:scale-[0.94] disabled:opacity-40 ${pressed ? "font-semibold text-accent" : "text-ink-3 hover:text-ink"}`;
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className={cls}>
      {icon}
      {tx(label)}
    </a>
  ) : (
    <button type="button" onClick={onClick} disabled={!onClick} aria-pressed={pressed} className={cls}>
      {icon}
      {tx(label)}
      {pressed && <span aria-hidden="true" className="absolute bottom-1 size-1 rounded-full bg-accent" />}
    </button>
  );
}

export function ReaderToolbar({ item, originalUrl, originalLabel, onOutline, onShare }: {
  item: Starrable;
  /** Missing while the article is still loading. */
  originalUrl?: string;
  originalLabel: string;
  /** Long reads: opens the outline. */
  onOutline?: () => void;
  onShare: () => void;
}) {
  const tx = useTranslate();
  const hidden = useReadingDown();
  const star = useStar(item);
  const [sharePulse, setSharePulse] = useState(0);
  const handleShare = () => {
    setSharePulse((n) => n + 1);
    onShare();
  };
  return (
    <nav
      aria-label={tx("阅读工具")}
      className={`fixed inset-x-0 bottom-0 z-40 bg-surface/92 pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] shadow-[0_-1px_0_var(--line),0_-8px_24px_-12px_rgba(0,0,0,0.12)] backdrop-blur-xl backdrop-saturate-150 transition-transform duration-300 ease-[var(--spring-smooth)] lg:hidden ${hidden ? "translate-y-full" : ""}`}
    >
      <div className={`mx-auto grid h-[52px] max-w-[640px] ${onOutline ? "grid-cols-4" : "grid-cols-3"}`}>
        <Tool
          pressed={star.on}
          onClick={star.toggle}
          label={star.on ? "已收藏" : "收藏"}
          icon={
            <span key={star.pulse} className={`flex ${star.pulse ? "anim-bump" : ""}`}>
              <IconBookmark size={21} filled={star.on} />
            </span>
          }
        />
        {onOutline && <Tool onClick={onOutline} label="目录" icon={<IconList size={21} />} />}
        <Tool
          onClick={handleShare}
          label="分享"
          icon={
            <span key={sharePulse} className={`flex ${sharePulse ? "anim-bump" : ""}`}>
              <IconShare size={21} />
            </span>
          }
        />
        {originalUrl ? <Tool href={originalUrl} label={originalLabel} icon={<IconExternal size={21} />} /> : <Tool label={originalLabel} icon={<IconExternal size={21} />} />}
      </div>
    </nav>
  );
}

export interface ActionRow {
  key: string;
  label: string;
  icon: ReactNode;
  onSelect?: () => void;
  href?: string;
  download?: boolean;
}

/** The article's further actions as a sheet of rows (phones; desktop keeps its menu). */
export function ActionsSheet({ open, onClose, rows }: { open: boolean; onClose: () => void; rows: ActionRow[] }) {
  const tx = useTranslate();
  const row = "flex h-[54px] w-full items-center gap-3.5 rounded-tile px-3 text-left text-[15.5px] font-medium text-ink transition-[background-color,transform] duration-150 active:scale-[0.99] active:bg-bg-sunk";
  const iconBox = "grid size-8 shrink-0 place-items-center rounded-control bg-bg-sunk text-ink-3";
  return (
    <Sheet open={open} onClose={onClose} label={tx("更多操作")}>
      <ul className="divide-y divide-line-soft px-2 pt-2">
        {rows.map((r) => (
          <li key={r.key} className="py-0.5 first:pt-0 last:pb-0">
            {r.href ? (
              <a href={r.href} download={r.download} onClick={onClose} className={row}>
                <span className={iconBox}>{r.icon}</span>
                {tx(r.label)}
              </a>
            ) : (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  r.onSelect?.();
                }}
                className={row}
              >
                <span className={iconBox}>{r.icon}</span>
                {tx(r.label)}
              </button>
            )}
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
