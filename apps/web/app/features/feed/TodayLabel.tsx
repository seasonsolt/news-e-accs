import { beijingDate } from "@aihot/contracts/time";
import { useTranslate } from "../../lib/i18n";
import { weekdayShort } from "../../lib/format";

/** The day the page shows (the time machine's, else today), in a deck's kicker. */
export function TodayLabel({ at }: { at?: string | null }) {
  const tx = useTranslate();
  const day = at ?? beijingDate(Date.now());
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return (
    <span suppressHydrationWarning>
      {y}.{String(m).padStart(2, "0")}.{String(d).padStart(2, "0")} · {tx(weekdayShort(day))}
    </span>
  );
}
