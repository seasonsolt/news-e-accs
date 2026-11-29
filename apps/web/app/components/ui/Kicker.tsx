import type { ReactNode } from "react";

/** A small spaced label in the accent, led by a short bar: 头条, 今日看点, 关于本站. */
export function Kicker({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className={`flex items-center gap-2.5 text-[11.5px] font-semibold uppercase tracking-[0.22em] text-accent ${className}`}>
      <span className="h-[2px] w-5 rounded-full bg-gradient-to-r from-accent to-accent/50" aria-hidden="true" />
      {children}
    </div>
  );
}
