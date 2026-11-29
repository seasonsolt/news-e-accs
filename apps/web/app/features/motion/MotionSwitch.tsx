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
      className={`flex h-[34px] items-center justify-center gap-2 rounded-full border border-line bg-bg-sunk px-3 text-[12px] text-ink-3 transition-[color,background-color,border-color,transform] duration-150 ease-[var(--spring-snappy)] hover:border-line-strong hover:text-ink active:scale-[0.97] ${className}`}>
      <span aria-hidden="true" className={`size-2 rounded-full transition-[background-color,box-shadow] duration-200 ${reduced ? "bg-accent shadow-[0_0_6px_var(--accent)]" : "bg-ink-4/40"}`} /><Text value="减少动效" /></button>
  );
}
