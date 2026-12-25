// Reading progress for long pages (an item's body, a report, the manifesto): a delicate brass hairline
// across the top with a miniature watchmaker pinion rolling along it, turned strictly by scroll distance.
import { useEffect, useRef } from "react";
import { reducedMotion } from "../../lib/motion";

/** The gear's diameter in px: compact and unobtrusive so it never competes with sticky headers or text. */
const GEAR = 14;

export function ReadingGear() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let frame = 0;
    let maxScroll = 0;
    let width = 0;
    let desktop = false;
    const measure = () => {
      maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      width = window.innerWidth;
      desktop = width >= 961;
    };
    const update = () => {
      frame = 0;
      const el = ref.current;
      if (!el) return;
      const p = maxScroll > 0 ? Math.min(1, Math.max(0, window.scrollY / maxScroll)) : 0;
      el.style.setProperty("--read", p.toFixed(4));
      if (desktop) {
        const travel = p * Math.max(0, width - GEAR);
        const turn = reducedMotion() ? 0 : (travel / (Math.PI * GEAR)) * 360;
        el.style.setProperty("--gear-x", `${travel.toFixed(2)}px`);
        el.style.setProperty("--gear-turn", `${turn.toFixed(1)}deg`);
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const onResize = () => {
      measure();
      schedule();
    };
    measure();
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
  }, []);
  return (
    <div ref={ref} className="reading-gear" aria-hidden="true">
      <div className="reading-gear-bar" />
      <svg viewBox="0 0 24 24" className="reading-gear-wheel" style={{ width: GEAR, height: GEAR }}>
        {/* circumference 2π·9.6 ≈ 60.3: a 3.016 dash and gap give ten crisp escapement teeth */}
        <circle cx="12" cy="12" r="9.6" fill="none" stroke="currentColor" strokeWidth="2.6" strokeDasharray="3.016 3.016" />
        <circle cx="12" cy="12" r="6.4" fill="var(--bg)" stroke="currentColor" strokeWidth="2.4" />
        <circle cx="12" cy="12" r="2.1" fill="currentColor" />
      </svg>
    </div>
  );
}
