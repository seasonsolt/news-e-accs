// The lights a page can stand in. A story keeps the sky of the hour it broke (Beijing), as on the front page;
// other pages choose one. There are six, each a still of the same field (tools/art/story-sky/render.ts) and the
// colours the page is then read in (light.css).
import { beijingTime } from "@aihot/contracts/time";
import { horizonAt, skyGradient } from "./sky.ts";

export type PageLight = "night" | "dawn" | "day" | "gold" | "dusk" | "evening";

/** Short Chinese period names for time-of-day dividers (translated via messages.ts on English pages). */
export const LIGHT_LABEL: Record<PageLight, string> = {
  dawn: "清晨",
  day: "白天",
  gold: "午后",
  dusk: "黄昏",
  evening: "入夜",
  night: "深夜",
};

/** Representative horizon colour dot for each period. */
export const LIGHT_SWATCH: Record<PageLight, string> = {
  dawn: "#e39c88",
  day: "#7fb0cc",
  gold: "#d8a454",
  dusk: "#c8889a",
  evening: "#3b5684",
  night: "#224660",
};

/** When each light begins, in hours; before the first it is still night. */
const BEGINS: ReadonlyArray<readonly [number, PageLight]> = [[5, "dawn"], [7.5, "day"], [15.75, "gold"], [18, "dusk"], [19.25, "evening"], [23.5, "night"]];

/** The hour each still was taken (PLATES in render.ts), for the painted sky behind it. */
const TAKEN: Record<PageLight, number> = { night: 3.17, dawn: 5.5, day: 10.5, gold: 17.2, dusk: 18.6, evening: 21.4 };

/** The sky of a light as a CSS gradient: what shows until its still has loaded, and above it. */
export const paintedSky = (light: PageLight): string => skyGradient(TAKEN[light]);

/** The Beijing hour of a moment, 0 to 24. */
export function hourOfDay(iso: string): number {
  const [hour, minute] = beijingTime(iso).split(":").map(Number) as [number, number];
  return hour + minute / 60;
}

export function pageLight(iso: string): PageLight {
  const hour = hourOfDay(iso);
  return BEGINS.findLast(([from]) => hour >= from)?.[1] ?? "night";
}

/** Where moments fall on a strip of the light between the first and the last, in percent, and the strip itself. */
export function lightStrip(times: readonly string[]): { places: number[]; gradient: string } {
  const at = times.map((iso) => Date.parse(iso) / 3_600_000);
  const first = Math.min(...at), span = Math.max(Math.max(...at) - first, 1 / 60);
  const [edge, room] = [2, 96];
  const start = hourOfDay(new Date(first * 3_600_000).toISOString());
  // A sample an hour shows every dawn the strip crosses; past four days it is a texture of days.
  const steps = Math.min(96, Math.max(24, Math.ceil(span)));
  const stops = Array.from({ length: steps + 1 }, (_, i) => {
    const place = (i / steps) * 100;
    return `${horizonAt(start + ((place - edge) / room) * span)} ${place.toFixed(1)}%`;
  });
  return { places: at.map((t) => edge + ((t - first) / span) * room), gradient: `linear-gradient(90deg, ${stops.join(", ")})` };
}

/** Where moments fall across an explicit report window (e.g. yesterday 07:00 → today 07:00), clamped to [2%, 98%]. */
export function windowStrip(startIso: string, endIso: string, times: readonly string[]): { places: number[]; gradient: string } {
  const startMs = Date.parse(startIso), endMs = Date.parse(endIso);
  const spanHours = Math.max((endMs - startMs) / 3_600_000, 1);
  const startHour = hourOfDay(startIso);
  const [edge, room] = [2, 96];
  const steps = Math.min(96, Math.max(24, Math.ceil(spanHours * 2)));
  const stops = Array.from({ length: steps + 1 }, (_, i) => {
    const place = (i / steps) * 100;
    return `${horizonAt(startHour + ((place - edge) / room) * spanHours)} ${place.toFixed(1)}%`;
  });
  const places = times.map((iso) => {
    const ratio = (Date.parse(iso) - startMs) / Math.max(1, endMs - startMs);
    return edge + Math.min(1, Math.max(0, ratio)) * room;
  });
  return { places, gradient: `linear-gradient(90deg, ${stops.join(", ")})` };
}
