// Which of the picks the front page leads with, and the sky hour and wind of the opening field.
// The list is the timeline's own first page; nothing here is written by hand or fetched again.
import type { TimelineCard } from "@aihot/contracts/site";
import { beijingDate } from "@aihot/contracts/time";
import { restHours } from "../sky/sky.ts";

const HOUR = 3_600_000;

export const sourcesOf = (c: TimelineCard) => (c.group ? c.group.additionalSourceCount + 1 : 1);

/** Most sources first, then the highest score. */
const byWeight = (a: TimelineCard, b: TimelineCard) => sourcesOf(b) - sourcesOf(a) || (b.item.score ?? 0) - (a.item.score ?? 0);

/** The day's lead: of the newest day's picks, the one most sources reported, then the highest scored. */
export function leadCard(cards: TimelineCard[]): TimelineCard | null {
  if (cards.length === 0) return null;
  const day = beijingDate(cards[0]!.anchorAt);
  return cards.filter((c) => beijingDate(c.anchorAt) === day && c.item.title).sort(byWeight)[0] ?? null;
}

const beijingHours = (at: string | number) => new Date(at).getTime() / HOUR + 8;

/** The opening field's sky hour (snapped out of unreadable half-light) and wind from the day's lead. */
export function heroSky(cards: TimelineCard[], now: number): { hours: number; wind: number } {
  const lead = leadCard(cards);
  return { hours: restHours(beijingHours(now)), wind: lead ? sourcesOf(lead) : 1 };
}
