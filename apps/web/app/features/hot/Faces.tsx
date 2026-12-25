import { Text, useTranslate } from "../../lib/i18n";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { HOT_FACE_LIMIT, type HotParticipant } from "@aihot/contracts/site";
import { SourceAvatar } from "../../components/ui/SourceAvatar";
import { Sheet } from "../../components/ui/Sheet";

/**
 * Who is talking about a hot story: overlapping faces of the 精选组 sources in the order the server
 * gives (T1, T1.5, T2), then a count for everyone else, 氛围组 included. Hover lists every name; where
 * the faces are their own control (not inside a link), a tap or Enter opens the list, so phones and
 * keyboards reach it too.
 */
export function Faces({ participants, total, size = 24, interactive = true }: { participants: HotParticipant[]; total: number; size?: number; interactive?: boolean }) {
  const shown = participants.filter((p) => p.kind === "editorial").slice(0, HOT_FACE_LIMIT);
  const rest = total - shown.length;
  const names = participants.map((p) => p.name).join("、");
  const faces = (
    <>
      {shown.map((p, i) => (
        <span key={p.name} className={`rounded-full ring-2 ring-surface ${i ? "-ml-1.5" : ""}`}>
          <SourceAvatar name={p.name} iconUrl={p.iconUrl} iconSrcSet={p.iconSrcSet} size={size} />
        </span>
      ))}
      {rest > 0 && (
        <span className="-ml-1.5 inline-flex items-center justify-center rounded-full bg-bg-sunk px-1.5 text-[12px] font-medium leading-none text-ink-3 ring-2 ring-surface dark:bg-bg-muted" style={{ height: Math.max(size, 22), minWidth: Math.max(size, 22) }}>
          +{rest}
        </span>
      )}
    </>
  );
  if (!interactive) {
    return (
      <span className="relative z-10 flex shrink-0 items-center" title={names}>
        {faces}
      </span>
    );
  }
  return <FacesButton participants={participants} total={total} names={names}>{faces}</FacesButton>;
}

function FacesButton({ participants, total, names, children }: { participants: HotParticipant[]; total: number; names: string; children: React.ReactNode }) {
  const tx = useTranslate();
  // Desktop: anchored popover under the faces; phones: native bottom sheet.
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const [sheetMounted, setSheetMounted] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const open = at !== null || sheetOpen;
  const root = useRef<HTMLSpanElement>(null);
  const popup = useRef<HTMLSpanElement>(null);
  const id = useId();
  useEffect(() => {
    if (at === null) return;
    const close = () => setAt(null);
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node) && !popup.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", close, { passive: true });
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", close);
      window.removeEventListener("resize", close);
    };
  }, [at]);
  const editorial = participants.filter((p) => p.kind === "editorial");
  const signal = participants.filter((p) => p.kind !== "editorial");
  const more = total - participants.length;
  const listContent = (
    <>
      {editorial.length > 0 && (
        <div>
          <span className="block text-[12px] font-semibold text-ink-4"><Text value="精选组" /></span>
          <span className="mt-1 block text-[14px] leading-relaxed text-ink-2 lg:mt-0.5 lg:text-[13px]">{editorial.map((p) => p.name).join("、")}</span>
        </div>
      )}
      {signal.length > 0 && (
        <div className={editorial.length ? "mt-3 lg:mt-2" : ""}>
          <span className="block text-[12px] font-semibold text-ink-4"><Text value="氛围组" /></span>
          <span className="mt-1 block text-[14px] leading-relaxed text-ink-2 lg:mt-0.5 lg:text-[13px]">{signal.map((p) => p.name).join("、")}</span>
        </div>
      )}
      {more > 0 && <span className="mt-3 block text-[12px] text-ink-4 lg:mt-2"><Text value="另有" />{more}<Text value="位未列出" /></span>}
    </>
  );
  return (
    <span ref={root} className="relative z-10 inline-flex shrink-0">
      <button
        type="button"
        title={names}
        aria-expanded={open}
        aria-controls={at !== null ? id : undefined}
        aria-haspopup="dialog"
        aria-label={tx("{0} 位参与者，查看名单", total)}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (open) {
            setAt(null);
            setSheetOpen(false);
            return;
          }
          if (typeof window !== "undefined" && window.matchMedia("(max-width: 960px)").matches) {
            setSheetMounted(true);
            setSheetOpen(true);
            return;
          }
          const r = e.currentTarget.getBoundingClientRect();
          const below = window.innerHeight - r.bottom > 240;
          setAt({ top: below ? r.bottom + 6 : Math.max(8, r.top - 6 - 240), left: Math.min(Math.max(8, r.left), document.documentElement.clientWidth - 248) });
        }}
        className="touch-target tap-scale -my-2.5 flex min-h-11 items-center rounded-full px-1 py-2.5 outline-offset-2 lg:-m-1 lg:min-h-0 lg:p-1"
      >
        {children}
      </button>
      {at !== null && createPortal(
        <span ref={popup} id={id} role="dialog" aria-label={tx("参与讨论的来源")} style={at} className="fixed z-50 max-h-[240px] w-[240px] overflow-y-auto rounded-control border border-line bg-raised p-3 text-[13px] leading-relaxed text-ink-2 shadow-[var(--shadow-pop)]">
          {listContent}
        </span>, document.body
      )}
      {sheetMounted && (
        <Sheet open={sheetOpen} onClose={() => setSheetOpen(false)} title={tx("参与讨论的来源")}>
          <div className="px-5 py-2">{listContent}</div>
        </Sheet>
      )}
    </span>
  );
}
