// The site opened from the phone's home screen has no browser bar, so no reload: there, pulling down at the
// top of a page reloads its data, with the ring mark turning as it is pulled and spinning while it loads.
// In a browser tab nothing is listened for, and the browser's own pull-to-refresh stays in charge.
import { useEffect, useRef, useState } from "react";
import { useRevalidator } from "react-router";
import { RingMark } from "@aihot/site/brand/Logo.tsx";
import { isPhone } from "./screens";

const TRIGGER = 64; // pulled this far (after resistance), letting go reloads
const MAX = 96;

function standalone(): boolean {
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function PullToRefresh() {
  const revalidator = useRevalidator();
  const revalidate = useRef(revalidator.revalidate);
  revalidate.current = revalidator.revalidate;
  const indicator = useRef<HTMLDivElement>(null);
  const badge = useRef<HTMLSpanElement>(null);
  const spinner = useRef<HTMLSpanElement>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    // A listener that may hold scrolling back costs every scroll, so it exists only where it is used.
    if (!standalone()) return;
    let start: { x: number; y: number } | null = null;
    let pulling = false;
    let distance = 0;
    let busy = false;
    const paint = (dist: number, animate: boolean, isBusy = false) => {
      const box = indicator.current;
      const ring = spinner.current;
      const pill = badge.current;
      if (!box) return;
      box.style.transition = animate ? "transform 280ms var(--spring-heavy), opacity 220ms ease-out" : "none";
      box.style.transform = `translate3d(0, ${dist - 44}px, 0)`;
      box.style.opacity = dist === 0 && !isBusy ? "0" : "1";
      const progress = Math.min(1, dist / TRIGGER);
      if (pill) pill.style.transform = progress >= 1 || isBusy ? "scale(1.05)" : "scale(0.95)";
      if (ring && !isBusy) {
        ring.style.transform = `rotate(${progress * 300}deg)`;
        ring.style.opacity = String(0.35 + progress * 0.65);
      }
    };
    const onCancel = () => {
      start = null;
      pulling = false;
      distance = 0;
      if (!busy) paint(0, true);
    };
    const onStart = (e: TouchEvent) => {
      onCancel();
      if (busy || e.touches.length !== 1 || window.scrollY > 0 || !isPhone()) return;
      // Not inside a sheet, the search or anything else laid over the page (they hold the page still).
      if (document.documentElement.style.overflow === "hidden" || (e.target instanceof Element && e.target.closest('[role="dialog"]'))) return;
      start = { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY };
      pulling = false;
      distance = 0;
    };
    const onMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return onCancel();
      if (!start) return;
      const dy = e.touches[0]!.clientY - start.y;
      const dx = e.touches[0]!.clientX - start.x;
      if (!pulling) {
        if (dy < -4 || Math.abs(dx) > Math.max(10, dy)) start = null; // scrolling or swiping: not ours
        if (!start || dy < 8 || window.scrollY > 0) return;
        pulling = true;
      }
      e.preventDefault(); // the page stays put while the mark comes down
      // Asymptotic rubber-band resistance: tactile pull that naturally firms up past the trigger threshold.
      distance = MAX * (1 - Math.exp(-Math.max(0, dy - 8) / 145));
      paint(distance, false);
    };
    const onEnd = () => {
      if (!start) return;
      start = null;
      if (!pulling) return;
      pulling = false;
      if (distance < TRIGGER) return paint(0, true);
      busy = true;
      setLoading(true);
      paint(TRIGGER, true, true);
      void revalidate
        .current()
        .catch(() => {})
        .finally(() => {
          busy = false;
          setLoading(false);
          paint(0, true, false);
        });
    };
    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchmove", onMove, { passive: false });
    document.addEventListener("touchend", onEnd);
    document.addEventListener("touchcancel", onCancel);
    return () => {
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", onCancel);
    };
  }, []);

  return (
    <div
      ref={indicator}
      aria-hidden="true"
      className="pointer-events-none fixed inset-x-0 top-[calc(var(--nav-h)+var(--safe-top))] z-30 flex justify-center lg:hidden"
      style={{ transform: "translate3d(0, -44px, 0)", opacity: 0 }}
    >
      <span ref={badge} className={`grid size-9 place-items-center rounded-full bg-surface text-accent shadow-[var(--shadow-soft)] ring-1 transition-transform duration-200 ease-[var(--spring-snappy)] ${loading ? "ring-accent/45" : "ring-line-soft"}`}>
        <span ref={spinner} className="flex">
          <RingMark className="size-[18px]" spinning={loading} />
        </span>
      </span>
    </div>
  );
}
