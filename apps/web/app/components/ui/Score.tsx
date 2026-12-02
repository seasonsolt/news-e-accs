import { ITEM_COPY } from "@aihot/site";
import { Text, useTranslate } from "../../lib/i18n";

/**
 * The AI score as a quiet signal under a 90-8-2 attention budget: only genuine standouts (85+)
 * carry a tinted pill badge; ordinary scores stay borderless whisper typography.
 */
const TIERS = [
  { min: 85, pill: true, className: "h-[20px] rounded-full px-2 ring-1 ring-inset bg-hot-soft text-hot ring-hot/30" },
  { min: 70, pill: false, className: "text-ink-4" },
  { min: 0, pill: false, className: "text-ink-4/80" },
];

/** The score readers see: none when the site keeps scores from them. */
export function shownScore(score: number | null): number | null {
  return ITEM_COPY.showScore ? score : null;
}

/**
 * "AI 评分 88". With `desktopLabel` phones see only the number: one signal whose label appears from the
 * desktop breakpoint, rather than a desktop and a phone copy of the same badge.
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
      className={`inline-flex shrink-0 items-center whitespace-nowrap ${tier.pill ? "gap-1.5" : "gap-1"} ${tier.className}`}
    >
      <span className={`text-[11px] font-medium leading-none opacity-80${desktopLabel ? " hidden lg:inline" : ""}`}><Text value="AI 评分" /></span>
      {tier.pill && <span className={`h-2.5 w-px bg-current opacity-25${desktopLabel ? " hidden lg:block" : ""}`} aria-hidden="true" />}
      <span className={`mono leading-none tabular-nums ${tier.pill ? "text-[12px] font-bold" : "text-[12px] font-medium"}`}>{value}</span>
    </span>
  );
}
