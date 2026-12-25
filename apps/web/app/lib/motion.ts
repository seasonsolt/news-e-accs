// Moving the page for the reader: their reduced-motion preference, jumps to anchors, and which section of
// the page they are reading.
import { useEffect, useRef, useState } from "react";

export const reducedMotionQuery = (): MediaQueryList => matchMedia("(prefers-reduced-motion: reduce)");

/** Whether the reader asked for reduced motion: still drawings, no animations, instant jumps. */
export const reducedMotion = (): boolean => document.documentElement.dataset.motion === "reduced" || reducedMotionQuery().matches;

/** How the page scrolls for the reader: smoothly, or at once under reduced motion. */
export const scrollBehavior = (): ScrollBehavior => (reducedMotion() ? "auto" : "smooth");

/** Where an anchor stops after a jump: its scroll margin below the window's top. */
const landing = (el: Element) => parseFloat(getComputedStyle(el).scrollMarginTop) || 0;

/**
 * Scrolls an anchor to the top (its scroll margin keeps it clear of the bar) and puts it in the address
 * without a new history entry: back still leaves the page for the one it came from, at its position.
 */
export function scrollToAnchor(id: string) {
  const target = document.getElementById(id);
  if (!target) return;
  target.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
  history.replaceState(history.state, "", `${location.pathname}${location.search}#${id}`);
}

/**
 * The section being read, followed while `watch` is on: the last of `ids` whose start has reached its
 * landing, so a jump to a section marks it. Several short sections can share the bottom of the page: there
 * the one just jumped to is marked (scrolling away forgets it), or else the last. `go` jumps to a section.
 */
export function useCurrentSection(ids: string[], watch = true): [string | null, (id: string) => void] {
  const [current, setCurrent] = useState<string | null>(null);
  const jumped = useRef<{ id: string; landed: boolean } | null>(null);
  const key = ids.join(" ");
  useEffect(() => {
    if (!watch) return;
    const sections = key.split(" ").filter(Boolean);
    const margins = new Map<string, number>();
    const cacheMargins = () => {
      margins.clear();
      for (const id of sections) {
        const el = document.getElementById(id);
        if (el) margins.set(id, landing(el));
      }
    };
    let frame = 0;
    const update = () => {
      frame = 0;
      let at: string | null = null;
      for (const id of sections) {
        const el = document.getElementById(id);
        // Fractional positions need one pixel of tolerance.
        if (el && el.getBoundingClientRect().top <= (margins.get(id) ?? 0) + 1) at = id;
      }
      const bottom = window.scrollY > 0 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      if (bottom) {
        at = jumped.current?.id ?? sections.at(-1) ?? null;
        if (jumped.current) jumped.current.landed = true;
      } else if (jumped.current?.landed) jumped.current = null;
      setCurrent(at);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const onResize = () => {
      cacheMargins();
      schedule();
    };
    cacheMargins();
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", onResize, { passive: true });
    const resized = new ResizeObserver(onResize);
    resized.observe(document.body);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", onResize);
      resized.disconnect();
    };
  }, [key, watch]);
  const go = (id: string) => {
    const el = document.getElementById(id);
    if (!el) return;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    const destination = window.scrollY + el.getBoundingClientRect().top - landing(el);
    jumped.current = destination >= max - 1 ? { id, landed: false } : null;
    setCurrent(id);
    scrollToAnchor(id);
  };
  return [current, go];
}
