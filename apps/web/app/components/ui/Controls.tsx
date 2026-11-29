import type { ReactNode, SelectHTMLAttributes } from "react";
import { IconCheck, IconChevronDown } from "../icons";

type Variant = "primary" | "secondary";
const VARIANTS: Record<Variant, string> = {
  primary: "bg-accent text-accent-contrast shadow-[inset_0_1px_0_rgba(255,247,224,0.35),0_4px_12px_-4px_rgba(0,0,0,0.28)] hover:-translate-y-px hover:bg-accent-ink hover:shadow-[inset_0_1px_0_rgba(255,247,224,0.45),0_6px_16px_-4px_rgba(0,0,0,0.34)] disabled:pointer-events-none disabled:opacity-45",
  secondary: "border border-line-strong bg-surface text-ink-2 shadow-[var(--shadow-card)] hover:border-ink-4 hover:bg-raised hover:text-ink hover:shadow-[var(--shadow-card-hover)] disabled:pointer-events-none disabled:opacity-50",
};

type Size = "md" | "lg";
const SIZES: Record<Size, string> = { md: "h-11 px-4 text-[13.5px] lg:h-9", lg: "h-11 px-5 text-[14.5px]" };

/** The pill button's classes, for links that look like buttons. */
export function buttonClass(variant: Variant = "secondary", size: Size = "md"): string {
  return `inline-flex items-center justify-center gap-1.5 rounded-full font-medium transition-[background-color,border-color,color,box-shadow,transform] duration-200 ease-[var(--spring-snappy)] active:translate-y-px active:scale-[0.98] ${SIZES[size]} ${VARIANTS[variant]}`;
}

/** Native select as a pill, like the site's other controls. */
export function Select({ className = "", children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={`group relative inline-flex ${className}`}>
      <select
        className="h-11 w-full cursor-pointer appearance-none rounded-full border border-line-strong bg-surface py-0 pl-3.5 pr-8 text-[16px] text-ink-2 shadow-[var(--shadow-card)] outline-none transition-[border-color,box-shadow,color,background-color] duration-150 hover:border-ink-4 hover:bg-raised hover:text-ink focus:border-accent focus:shadow-[0_0_0_3px_var(--accent-soft)] lg:h-8 lg:text-[12.5px]"
        {...rest}
      >
        {children}
      </select>
      <IconChevronDown size={14} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink-4 transition-colors group-hover:text-ink-3 group-focus-within:text-accent" />
    </span>
  );
}

/**
 * A filter that combines with others: a pill with its own small check mark, so a row of them reads
 * as "pick any" rather than the one-of-many `PillTabs` switch.
 */
export function ToggleChip({ on, onToggle, children, compact = false }: { on: boolean; onToggle: () => void; children: ReactNode; compact?: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onToggle}
      className={`relative inline-flex shrink-0 select-none items-center gap-1.5 whitespace-nowrap rounded-full border pl-2 pr-3 text-[12.5px] font-medium transition-[background-color,border-color,color,box-shadow,transform] duration-200 ease-[var(--spring-snappy)] active:translate-y-px active:scale-[0.97] ${compact ? "h-8 before:absolute before:-inset-x-1 before:-inset-y-1.5 before:content-['']" : "h-11 pr-3.5 text-[13px] lg:h-8 lg:pr-3 lg:text-[12.5px]"} ${on ? "border-accent/40 bg-accent-soft text-accent shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]" : "border-line-strong bg-surface text-ink-2 shadow-[var(--shadow-card)] hover:border-ink-4 hover:bg-raised hover:text-ink"}`}
    >
      <span aria-hidden="true" className={`inline-flex size-4 items-center justify-center rounded-full border transition-[background-color,border-color,transform] duration-200 ease-[var(--spring-snappy)] ${on ? "scale-100 border-accent bg-accent text-accent-contrast" : "scale-95 border-line-strong bg-bg-sunk/60"}`}>
        <IconCheck size={10.5} strokeWidth={3} className={`transition-[opacity,transform] duration-200 ease-[var(--spring-snappy)] ${on ? "scale-100 opacity-100" : "scale-50 opacity-0"}`} />
      </span>
      {children}
    </button>
  );
}
