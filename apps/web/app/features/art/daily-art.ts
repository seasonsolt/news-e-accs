import { addDays, calendarDate, calendarMidnight } from "@aihot/contracts/time";

export interface DailyArtClock {
  date: string;
  until: number;
  timeZone: string;
}

/** One public calendar day, independent of a reader's locale or system time zone. */
export function dailyArtClock(now: number, timeZone: string): DailyArtClock {
  const date = calendarDate(now, timeZone);
  let until: number;
  try {
    until = calendarMidnight(addDays(date, 1), timeZone).getTime();
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    // Some zones start a calendar day after 00:00 when their clocks move forward.
    let before = now;
    let after = now + 48 * 3_600_000;
    while (after - before > 1) {
      const middle = Math.floor((before + after) / 2);
      if (calendarDate(middle, timeZone) === date) before = middle;
      else after = middle;
    }
    until = after;
  }
  return { date, until, timeZone };
}
