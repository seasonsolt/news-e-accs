import { useEffect, useRef, useState, type ReactNode } from "react";
import { Presence } from "./Presence";

/** A small dropdown anchored to a trigger; closes on outside click, Escape or choosing an entry. */
export function Menu({ trigger, label, children, labeled = false }: {
  trigger: ReactNode;
  label: string;
  children: (close: () => void) => ReactNode;
  /** The trigger shows its own text (a word and a chevron) rather than a single icon. */
  labeled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const firstFocus = useRef<"first" | "last">("first");
  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    const items = menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
    (firstFocus.current === "last" ? items?.[items.length - 1] : items?.[0])?.focus();
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-label={labeled ? undefined : label}
        title={labeled ? undefined : label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => { firstFocus.current = "first"; setOpen(!open); }}
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          firstFocus.current = e.key === "ArrowUp" ? "last" : "first";
          setOpen(true);
          if (open) {
            const items = menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
            (e.key === "ArrowUp" ? items?.[items.length - 1] : items?.[0])?.focus();
          }
        }}
        className={`inline-flex h-11 items-center justify-center rounded-control transition-[color,background-color,border-color,transform] duration-150 ease-[var(--spring-snappy)] active:scale-[0.96] lg:h-8 ${labeled ? "gap-1 border border-line bg-surface px-3 text-[14px] shadow-[var(--shadow-card)] hover:border-line-strong lg:text-[13px]" : "w-11 lg:w-8"} ${open ? "bg-bg-sunk text-ink" : "text-ink-3 hover:bg-bg-sunk hover:text-ink"}`}
      >
        {trigger}
      </button>
      <div inert={!open} aria-hidden={!open || undefined}>
        <Presence show={open} enter="anim-drop-in" exit="anim-drop-out" duration={140}>
          <div
            ref={menuRef}
            role="menu"
            aria-label={label}
            onKeyDown={(e) => {
              if (e.key === "Tab") { setOpen(false); return; }
              if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
              e.preventDefault();
              const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
              const current = items.indexOf(document.activeElement as HTMLElement);
              const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1
                : (current + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
              items[next]?.focus();
            }}
            className="absolute right-0 top-[calc(100%+8px)] z-50 min-w-[176px] origin-top-right overflow-hidden rounded-tile border border-line bg-raised p-1 shadow-[var(--shadow-pop)] ring-1 ring-inset ring-line-soft/50 lg:bg-raised/95 lg:backdrop-blur-md"
          >
            {children(close)}
          </div>
        </Presence>
      </div>
    </div>
  );
}

/** One entry of a Menu (a button or a link). */
export function MenuItem({ icon, children, onSelect, href, download }: { icon?: ReactNode; children: ReactNode; onSelect?: () => void; href?: string; download?: boolean }) {
  const cls = "group/item flex min-h-11 w-full items-center gap-2.5 rounded-control px-3 py-2.5 text-left text-[14px] text-ink-2 tap-row hover:bg-bg-sunk hover:text-ink focus-visible:bg-bg-sunk focus-visible:text-ink focus-visible:outline-none lg:min-h-0 lg:px-2.5 lg:py-2 lg:text-[13px]";
  const inner = (
    <>
      {icon && <span className="text-ink-4 transition-colors group-hover/item:text-ink-2">{icon}</span>}
      {children}
    </>
  );
  if (href) {
    return (
      <a role="menuitem" tabIndex={-1} href={href} download={download} onClick={onSelect} className={cls}>
        {inner}
      </a>
    );
  }
  return (
    <button role="menuitem" tabIndex={-1} type="button" onClick={onSelect} className={cls}>
      {inner}
    </button>
  );
}
