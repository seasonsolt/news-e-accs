// The phone's bottom sheet: slides up over a dimmed page, follows the finger down from its handle (or
// from its content once that is scrolled to the top) and closes when let go far or fast enough. While
// open the page behind does not scroll, focus stays inside, and Escape or the backdrop closes it.
import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Presence } from "./Presence";
import { IconCheck, IconClose } from "../icons";
import { useModal } from "./modal";
import { useTranslate } from "../../lib/i18n";

const CLOSE_DISTANCE = 110;
const CLOSE_VELOCITY = 0.6; // px per ms

/** A choice listed in a sheet: large type in a full-height row, the one in use in accent. */
export const sheetChoice = (on: boolean) => `flex min-h-12 items-center justify-between rounded-tile px-2 text-[16px] tap-row ${on ? "font-semibold text-accent" : "text-ink"}`;

/** The tick that ends the choice in use. */
export const ChoiceTick = () => <IconCheck size={19} strokeWidth={2.2} />;

export function Sheet({ open, onClose, title, children, footer, label, centered = false }: {
  open: boolean;
  onClose: () => void;
  /** From sm up, a dialog in the middle of the screen instead (the share poster). */
  centered?: boolean;
  title?: ReactNode;
  children: ReactNode;
  /** Optional sticky footer anchored above the bottom safe area. */
  footer?: ReactNode;
  /** Accessible name when there is no visible title. */
  label?: string;
}) {
  const tx = useTranslate();
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const handle = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useModal({ open, panel, onClose });
  useEffect(() => {
    if (!open) return;
    const el = panel.current;
    if (el) {
      el.style.transition = "";
      el.style.transform = "";
    }
    const scrim = backdrop.current;
    if (scrim) {
      scrim.style.transition = "";
      scrim.style.opacity = "";
    }
  }, [open]);

  // Dragging down: from the handle and header at any time, from the content when it is at its top.
  // Couples drag progress to backdrop opacity on the compositor and inherits release velocity.
  useEffect(() => {
    if (!open) return;
    const el = panel.current;
    const scrim = backdrop.current;
    const content = body.current;
    const grip = handle.current;
    if (!el || !grip) return;
    let drag: { y0: number; y: number; t: number; v: number } | null = null;
    const resetScrim = () => {
      if (scrim) {
        scrim.style.transition = "opacity 220ms ease";
        scrim.style.opacity = "";
      }
    };
    const begin = (y: number) => {
      drag = { y0: y, y, t: performance.now(), v: 0 };
      el.style.transition = "none";
      if (scrim) scrim.style.transition = "none";
    };
    const follow = (y: number) => {
      if (!drag) return;
      const now = performance.now();
      drag.v = (y - drag.y) / Math.max(1, now - drag.t);
      drag.y = y;
      drag.t = now;
      const offset = Math.max(0, y - drag.y0);
      const progress = Math.min(1, offset / 320);
      el.style.transform = `translate3d(0, ${offset}px, 0)`;
      if (scrim) scrim.style.opacity = String(Math.max(0.15, 1 - progress * 0.72));
    };
    const release = (cancelled = false) => {
      if (!drag) return;
      const moved = drag.y - drag.y0;
      const velocity = drag.v;
      const fast = velocity > CLOSE_VELOCITY && performance.now() - drag.t < 100;
      drag = null;
      resetScrim();
      if (!cancelled && (moved > CLOSE_DISTANCE || (fast && moved > 12))) {
        el.style.transition = "transform 220ms cubic-bezier(0.4, 0, 1, 1)";
        el.style.transform = "translate3d(0, 100%, 0)";
        close.current();
      } else {
        const ms = Math.max(170, Math.min(340, Math.round(300 - Math.abs(velocity) * 90)));
        el.style.transition = `transform ${ms}ms var(--spring-heavy)`;
        el.style.transform = "";
      }
    };
    const onGripUp = () => release();
    const cancel = () => release(true);
    const onGripDown = (e: PointerEvent) => {
      if (!e.isPrimary) return cancel();
      if (e.pointerType === "mouse" && e.button !== 0) return;
      if (e.target instanceof Element && e.target.closest("button, a")) return;
      grip.setPointerCapture(e.pointerId);
      begin(e.clientY);
    };
    const onGripMove = (e: PointerEvent) => follow(e.clientY);
    grip.addEventListener("pointerdown", onGripDown);
    grip.addEventListener("pointermove", onGripMove);
    grip.addEventListener("pointerup", onGripUp);
    grip.addEventListener("pointercancel", cancel);

    let touchY: number | null = null;
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return onTouchCancel();
      touchY = content && content.scrollTop <= 0 ? e.touches[0]!.clientY : null;
    };
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return onTouchCancel();
      if (touchY === null) return;
      const y = e.touches[0]!.clientY;
      if (!drag) {
        if (y - touchY < 6) {
          if (y < touchY) touchY = null; // scrolling the content up: leave it to the browser
          return;
        }
        begin(touchY);
      }
      e.preventDefault();
      follow(y);
    };
    const onTouchEnd = () => {
      touchY = null;
      release();
    };
    const onTouchCancel = () => {
      touchY = null;
      cancel();
    };
    content?.addEventListener("touchstart", onTouchStart, { passive: true });
    content?.addEventListener("touchmove", onTouchMove, { passive: false });
    content?.addEventListener("touchend", onTouchEnd);
    content?.addEventListener("touchcancel", onTouchCancel);
    return () => {
      grip.removeEventListener("pointerdown", onGripDown);
      grip.removeEventListener("pointermove", onGripMove);
      grip.removeEventListener("pointerup", onGripUp);
      grip.removeEventListener("pointercancel", cancel);
      content?.removeEventListener("touchstart", onTouchStart);
      content?.removeEventListener("touchmove", onTouchMove);
      content?.removeEventListener("touchend", onTouchEnd);
      content?.removeEventListener("touchcancel", onTouchCancel);
    };
  }, [open, centered]);

  if (typeof document === "undefined") return null;
  return createPortal(
    <Presence show={open} enter="anim-fade-in" exit="anim-fade-out" duration={220}>
      <div className={`fixed inset-0 z-[70] flex flex-col justify-end ${centered ? "sm:items-center sm:justify-center sm:p-6" : ""}`}>
        <button ref={backdrop} type="button" aria-label={tx("关闭")} tabIndex={-1} onClick={onClose} className="absolute inset-0 cursor-default touch-none bg-[rgba(8,12,18,0.52)]" />
        <div
          ref={panel}
          role="dialog"
          aria-modal="true"
          aria-labelledby={title ? titleId : undefined}
          aria-label={title ? undefined : label}
          tabIndex={-1}
          className={`sheet-panel anim-sheet-in relative mx-auto flex max-h-[88dvh] w-full max-w-[640px] flex-col rounded-t-sheet border-t border-line/90 bg-surface shadow-[0_-16px_48px_rgba(0,0,0,0.22)] outline-none ${centered ? "sm:w-auto sm:min-w-[400px] sm:rounded-sheet sm:border sm:border-line-strong/80 sm:pb-2 sm:shadow-[var(--shadow-pop)]" : ""}`}
        >
          <div ref={handle} className="group/handle touch-none select-none">
            <span aria-hidden="true" className={`mx-auto mt-2 block h-[4px] w-10 rounded-full bg-line-strong/85 transition-colors group-hover/handle:bg-ink-4 ${centered ? "sm:invisible" : ""}`} />
            {title && (
              <div className="flex min-h-12 items-center gap-3 border-b border-line-soft/75 pl-5 pr-2 pb-1">
                <h2 id={titleId} className="min-w-0 flex-1 text-[16px] font-bold leading-snug tracking-[-0.01em] text-ink">
                  {title}
                </h2>
                <button type="button" aria-label={tx("关闭")} onClick={onClose} className="group/close grid size-11 shrink-0 place-items-center rounded-full text-ink-3 transition-transform duration-150 ease-[var(--spring-snappy)] active:scale-95">
                  <span className="grid size-[30px] place-items-center rounded-full bg-bg-sunk transition-colors group-hover/close:bg-bg-muted group-hover/close:text-ink dark:bg-bg-muted dark:group-hover/close:bg-raised">
                    <IconClose size={15} strokeWidth={2} />
                  </span>
                </button>
              </div>
            )}
          </div>
          <div ref={body} className={`min-h-0 flex-1 overflow-y-auto overscroll-contain ${footer ? "pb-3" : "pb-[max(16px,var(--safe-bottom))]"}`}>
            {children}
          </div>
          {footer && (
            <div className="shrink-0 border-t border-line-soft bg-surface px-4 pb-[max(12px,var(--safe-bottom))] pt-3">
              {footer}
            </div>
          )}
        </div>
      </div>
    </Presence>,
    document.body,
  );
}
