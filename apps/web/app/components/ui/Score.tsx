import { ITEM_COPY } from "@aihot/site";
import { useTranslate } from "../../lib/i18n";

/**
 * The AI score as a quiet signal under a 90-8-2 attention budget: only genuine standouts (85+)
 * carry a tinted pill badge, 80+ reads in the same warm ink, and ordinary scores stay borderless
 * whisper typography.
 */
/** From here a score is worth a glance: the number and its dot on the time rail turn warm. */
export const WARM_SCORE = 80;

const TIERS = [
  { min: 85, pill: true, className: "h-[20px] rounded-full px-2 ring-1 ring-inset bg-hot-soft text-hot ring-hot/30" },
  { min: WARM_SCORE, pill: false, className: "text-hot" },
  { min: 70, pill: false, className: "text-ink-4" },
  { min: 0, pill: false, className: "text-ink-4/80" },
];

/** The score readers see: none when the site keeps scores from them. */
export function shownScore(score: number | null): number | null {
  return ITEM_COPY.showScore ? score : null;
}

/** The number alone; what it is stays in the tooltip and the accessible name ("AI 评分 88"). */
export function ScoreLabel({ score }: { score: number | null }) {
  const tx = useTranslate();
  const shown = shownScore(score);
  if (shown === null) return null;
  const value = Math.round(shown);
  const tier = TIERS.find((t) => value >= t.min)!;
  return (
    <span
      title={tx("AI 评分 {0}/100", value)}
      aria-label={tx("AI 评分 {0} 分", value)}
      className={`inline-flex shrink-0 items-center whitespace-nowrap ${tier.className}`}
    >
      <span className={`mono leading-none tabular-nums ${tier.pill ? "text-[12px] font-bold" : "text-[12px] font-medium"}`}>{value}</span>
    </span>
  );
}
