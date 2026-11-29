import { ITEM_COPY } from "@aihot/site";
import { Text, useTranslate } from "../../lib/i18n";

/**
 * The AI score as a small pill, tinted by tier under a 90-8-2 attention budget: only genuine standouts
 * (85+) carry the warm heat signal; solid picks (70+) sit in quiet brass; the rest stay neutral ink.
 */
const TIERS = [
  { min: 85, className: "bg-hot-soft text-hot ring-hot/30" },
  { min: 70, className: "bg-transparent text-ink-3 ring-line" },
  { min: 0, className: "bg-transparent text-ink-4 ring-line-soft" },
];

/** The score readers see: none when the site keeps scores from them. */
export function shownScore(score: number | null): number | null {
  return ITEM_COPY.showScore ? score : null;
}

/**
 * "AI 评分 · 88". With `desktopLabel` phones see only the number: one pill whose label appears from the
 * desktop breakpoint, rather than a desktop and a phone copy of the same pill.
 */
export function ScoreLabel({ score, desktopLabel = false }: { score: number | null; desktopLabel?: boolean }) {
  const tx = useTranslate();
  const shown = shownScore(score);
  if (shown === null) return null;
  const value = Math.round(shown);
  const tier = TIERS.find((t) => value >= t.min)!;
  return (
    <span
      title={tx("AI 评分 {0}/100", value)}
      aria-label={tx("AI 评分 {0} 分", value)}
      className={`inline-flex h-[20px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 ring-1 ring-inset ${tier.className}`}
    >
      <span className={`text-[11px] font-medium leading-none opacity-80${desktopLabel ? " hidden lg:inline" : ""}`}><Text value="AI 评分" /></span>
      <span className={`h-2.5 w-px bg-current opacity-25${desktopLabel ? " hidden lg:block" : ""}`} aria-hidden="true" />
      <span className="mono text-[12.5px] font-bold leading-none tabular-nums">{value}</span>
    </span>
  );
}
