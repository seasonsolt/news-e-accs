import { assertTimeZone, BEIJING_TIMEZONE } from "@aihot/contracts/time";
import { dailyArtClock, type DailyArtClock } from "./daily-art.ts";

const TIME_ZONE = assertTimeZone(process.env.REPORT_TIME_ZONE || BEIJING_TIMEZONE);

let cached: { from: number; clock: DailyArtClock } | undefined;

export function publicDailyArtClock(now = Date.now()): DailyArtClock {
  if (cached && now >= cached.from && now < cached.clock.until) return cached.clock;
  const clock = dailyArtClock(now, TIME_ZONE);
  cached = { from: now, clock };
  return clock;
}
