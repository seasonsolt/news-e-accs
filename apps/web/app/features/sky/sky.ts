// The colour of the sky through a day, shared by the 3D field (field.ts), the plain gradients that stand in
// for it (no WebGL, no script, still loading) and the text over them. Hours are Beijing's, 0 to 24; the sun
// keeps one schedule all year: up at 06:30 behind the stone, down at 18:30 behind the reader.

export interface Light {
  hour: number;
  /** The sun's height and bearing in degrees, the bearing measured from the stone (clockwise). */
  el: number;
  az: number;
  sun: number;
  moon: number;
  star: number;
  top: string;
  mid: string;
  hor: string;
  glow: string;
  amb: string;
  wheat: string;
  cloud: string;
}

const EVENING: Light = { hour: 21.5, el: -20, az: 340, sun: 0, moon: 0.8, star: 1.1, top: "#081427", mid: "#122744", hor: "#30506e", glow: "#1c3350", amb: "#2a465f", wheat: "#9d9d94", cloud: "#223c58" };
const MIDNIGHT: Light = { hour: 24.35, el: -20, az: 340, sun: 0, moon: 0.62, star: 1.9, top: "#070f20", mid: "#101f3a", hor: "#2a4562", glow: "#1c3350", amb: "#263f5a", wheat: "#979a94", cloud: "#17304f" };

/** In order of the hour; the first two repeat the end of the day so every hour has a neighbour on each side. */
export const LIGHTS: readonly Light[] = [
  { ...EVENING, hour: EVENING.hour - 24, az: EVENING.az - 360 },
  { ...MIDNIGHT, hour: MIDNIGHT.hour - 24, az: MIDNIGHT.az - 360 },
  { hour: 2.4, el: -18, az: -20, sun: 0, moon: 0.8, star: 0.9, top: "#091b30", mid: "#12324b", hor: "#2d5a70", glow: "#20465c", amb: "#2b4c62", wheat: "#9f9f92", cloud: "#294459" },
  { hour: 3.2, el: -14, az: -18, sun: 0, moon: 1, star: 0.75, top: "#0b2238", mid: "#16405a", hor: "#3f7484", glow: "#2c5a70", amb: "#33586e", wheat: "#aca995", cloud: "#38586e" },
  { hour: 4.5, el: -6, az: -14, sun: 0.26, moon: 0.1, star: 0.25, top: "#0e3448", mid: "#1f5a6b", hor: "#c98a78", glow: "#e2705a", amb: "#7d8f98", wheat: "#b09468", cloud: "#4d6f7c" },
  { hour: 5.5, el: 0.4, az: -9, sun: 0.42, moon: 0, star: 0, top: "#b9b6cf", mid: "#e3b3b4", hor: "#ffc6a0", glow: "#ff7a56", amb: "#a08ea6", wheat: "#b8966c", cloud: "#f7a898" },
  { hour: 6.6, el: 4.2, az: -5.5, sun: 1, moon: 0, star: 0, top: "#a9bfc4", mid: "#f3c998", hor: "#ffdca0", glow: "#ff9a4a", amb: "#a9a396", wheat: "#d0ad63", cloud: "#ffd9b0" },
  { hour: 9, el: 26, az: 22, sun: 1, moon: 0, star: 0, top: "#7fb0cc", mid: "#bcd8dc", hor: "#f3e9cf", glow: "#ffe2b0", amb: "#a6b2b6", wheat: "#d2b068", cloud: "#fff4e2" },
  { hour: 12.5, el: 56, az: 85, sun: 1, moon: 0, star: 0, top: "#6fa9cd", mid: "#acd0df", hor: "#e6eeea", glow: "#fff3d8", amb: "#adbbc4", wheat: "#d5b670", cloud: "#ffffff" },
  { hour: 15.5, el: 34, az: 138, sun: 1, moon: 0, star: 0, top: "#76a9c6", mid: "#b8d3d6", hor: "#f1e6cc", glow: "#ffecc4", amb: "#a8b0b0", wheat: "#d8b264", cloud: "#fff2dc" },
  { hour: 17.6, el: 8, az: 168, sun: 0.95, moon: 0, star: 0, top: "#92afc0", mid: "#dcc9b2", hor: "#f4cda2", glow: "#ffc890", amb: "#a69c92", wheat: "#dcaa56", cloud: "#ffd8ae" },
  { hour: 18.7, el: -1, az: 176, sun: 0.36, moon: 0, star: 0, top: "#a3adcb", mid: "#dfb2ba", hor: "#a9a6c4", glow: "#d98f9c", amb: "#9a8ca8", wheat: "#bd9a72", cloud: "#f2b4ae" },
  { hour: 19.8, el: -8, az: 190, sun: 0, moon: 0.45, star: 0.3, top: "#12294a", mid: "#2b4a74", hor: "#6d7a9a", glow: "#4a5a84", amb: "#55708a", wheat: "#a59c8a", cloud: "#4d5f82" },
  EVENING,
  MIDNIGHT,
];

export const hourOf = (hours: number) => ((hours % 24) + 24) % 24;

/** The two lights an hour falls between and how far it is from the first. */
export function lightsAt(hours: number): { a: number; b: number; f: number } {
  const hour = hourOf(hours);
  let a = 0;
  while (a < LIGHTS.length - 2 && hour >= LIGHTS[a + 1]!.hour) a++;
  const from = LIGHTS[a]!, to = LIGHTS[a + 1]!;
  return { a, b: a + 1, f: Math.min(1, Math.max(0, (hour - from.hour) / (to.hour - from.hour))) };
}

/** Halfway through dawn and dusk neither dark nor pale text can be read, so a stop there takes the nearer clear light. */
export function restHours(hours: number): number {
  const hour = hourOf(hours);
  for (const [from, to] of [[4.5, 5.5], [18.7, 19.8]] as const) {
    if (hour > from && hour < to) return hours - hour + (hour < (from + to) / 2 ? from : to);
  }
  return hours;
}

/** Whether the sky is bright enough for dark text. */
export function isDaylight(hours: number): boolean {
  const hour = hourOf(hours);
  return hour >= 5 && hour < 19.25;
}

const channels = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
const blend = (a: string, b: string, f: number, dim = 1) => {
  const from = channels(a), to = channels(b);
  return `rgb(${from.map((v, i) => Math.round((v + (to[i]! - v) * f) * dim)).join(" ")})`;
};

/** The colour over the horizon at an hour. */
export function horizonAt(hours: number): string {
  const { a, b, f } = lightsAt(hours);
  return blend(LIGHTS[a]!.hor, LIGHTS[b]!.hor, f);
}

/** The same light as a CSS gradient: sky above, the field below. */
export function skyGradient(hours: number): string {
  const { a, b, f } = lightsAt(hours);
  const from = LIGHTS[a]!, to = LIGHTS[b]!;
  const lit = 0.2 + 0.72 * Math.max(from.sun + (to.sun - from.sun) * f, 0.35 * (from.moon + (to.moon - from.moon) * f));
  return `linear-gradient(${blend(from.top, to.top, f)}, ${blend(from.mid, to.mid, f)} 34%, ${blend(from.hor, to.hor, f)} 64%, ${blend(from.wheat, to.wheat, f, lit)} 69%, ${blend(from.wheat, to.wheat, f, lit * 0.72)})`;
}
