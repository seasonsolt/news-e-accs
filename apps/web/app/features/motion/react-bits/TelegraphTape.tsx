import { Link } from "../../../lib/navigation";
import { Text, useTranslate } from "../../../lib/i18n";
// Adapted from React Bits CurvedLoop (https://reactbits.dev, David Haz), MIT + Commons Clause — see ./LICENSE.
// Keep the paper-feed idea, not the repeated SVG text, measuring copy or infinite clock. One real
// link per headline sits on a straight, natively scrollable tape in its final SSR position. Only a
// proven below-fold reveal or the replay control starts a four-second feed. Reader scrolling or
// following a headline settles it; runFrames also settles on viewport/tab exit and reduction.
import { useEffect, useRef } from "react";

import type { HotEntryView } from "@aihot/contracts/site";
import { hasFinePointer, useMotionAllowed } from "../preferences";
import { useInViewOnce } from "../viewport";
import { animateReadingChange } from "../reading-flow";

export function TelegraphTape({ entries }: { entries: readonly HotEntryView[] }) {
  const tx = useTranslate();
  const allowed = useMotionAllowed();
  const root = useRef<HTMLElement>(null);
  const tape = useRef<HTMLOListElement>(null);
  const stop = useRef<(() => void) | null>(null);
  const played = useRef(false);
  const seen = useInViewOnce(root, { enabled: allowed, skipInitial: true });
  function settle() { stop.current?.(); stop.current = null; }
  function print() {
    if (!allowed || !tape.current || !root.current || tape.current.getAnimations?.().length) return;
    settle();
    stop.current = animateReadingChange(tape.current, [
      { transform: "translateX(72px)", clipPath: "inset(0 0 0 100%)" },
      { transform: "translateX(0)", clipPath: "inset(0 0 0 0)" },
    ], 4000, 0, root.current);
  }
  useEffect(() => {
    if (!allowed) settle();
    return settle;
  }, [allowed]);
  useEffect(() => {
    if (!seen || played.current) return;
    played.current = true;
    print();
  }, [seen, allowed]);
  if (!entries.length) return null;
  return (
    <section ref={root} data-telegraph-tape="" aria-label={tx("热点电报")} className="mb-5 min-w-0 opacity-90 transition-opacity duration-200 hover:opacity-100">
      <div className="mb-1.5 flex items-center justify-between px-1 text-[11px] text-ink-4">
        <span className="mono tracking-[0.08em]"><Text value="热点电报 · 前五条" /></span>
        <button type="button" aria-label={tx("重播热点电报")} onClick={print}
          onPointerEnter={(event) => { if (event.pointerType !== "touch" && hasFinePointer()) print(); }}
          onFocus={() => { if (hasFinePointer()) print(); }}
          className="min-h-7 rounded-full border border-line bg-surface/60 px-2.5 text-[11px] text-ink-3 transition-[color,border-color,background-color,transform] duration-150 ease-[var(--spring-snappy)] hover:border-line-strong hover:bg-bg-sunk hover:text-accent active:scale-95"><Text value="重播" /></button>
      </div>
      <div className="telegraph-rollers relative min-w-0 overflow-hidden rounded-control border border-line bg-bg-sunk/80 px-3">
        <div onPointerDown={settle} onWheel={settle} onFocusCapture={settle} className="overflow-x-auto overscroll-x-contain py-0.5 scrollbar-none [mask-image:linear-gradient(90deg,transparent,black_18px,black_calc(100%-26px),transparent)]">
          <ol ref={tape} className="telegraph-paper flex w-max min-w-full items-center px-4 py-2.5 text-[12.5px] text-ink-2">
            {entries.slice(0, 5).map((entry, i) => (
              <li key={entry.story.publicId} className="flex items-center whitespace-nowrap">
                {i > 0 && <span aria-hidden="true" className="mx-3.5 text-line-strong/80">·</span>}
                <Link to={`/story/${entry.story.publicId}`} prefetch="intent" className="transition-colors hover:text-accent hover:underline decoration-accent/50 underline-offset-4 focus-visible:underline focus-visible:decoration-accent">{entry.story.title}</Link>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
