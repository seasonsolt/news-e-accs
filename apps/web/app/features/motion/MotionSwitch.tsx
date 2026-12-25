import { Text } from "../../lib/i18n";
// Reader-controlled motion, beside appearance on desktop and in the phone's More page. The toggle
// asks for less motion; switching it off never overrides the operating system's accessibility choice.
import { useSyncExternalStore } from "react";
import { setReduceMotion } from "../../lib/local-state";
import { subscribeMotionPreference } from "./preferences";

export function MotionSwitch({ className = "" }: { className?: string }) {
  const reduced = useSyncExternalStore(subscribeMotionPreference,
    () => document.documentElement.getAttribute("data-motion") === "reduced", () => false);
  return (
    <button type="button" aria-pressed={reduced} onClick={() => setReduceMotion(!reduced)}
      className={`flex h-11 min-w-[140px] shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-full border border-line-strong bg-surface px-3.5 text-[13px] text-ink-2 transition-[color,background-color,border-color,transform] duration-150 ease-[var(--spring-snappy)] hover:border-line-strong hover:text-ink active:scale-[0.97] lg:h-[34px] lg:min-w-0 lg:border-line lg:bg-bg-sunk lg:px-3 lg:text-[12px] lg:text-ink-3 ${className}`}>
      <span aria-hidden="true" className={`size-2 shrink-0 rounded-full transition-[background-color,box-shadow] duration-200 ${reduced ? "bg-accent shadow-[0_0_6px_var(--accent)]" : "bg-ink-4/40"}`} /><Text value="减少动效" /></button>
  );
}
