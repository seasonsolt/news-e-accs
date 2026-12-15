// HyperFrames composition for the 视频号 series 「AI 一问」: one question a layperson would ask about one
// news item, answered in a fixed order of beats (question → belief → turn → explain → answer → caveat →
// takeaway). Pure builders that scripts/question-video.ts renders into the frame-accurate MP4 and cover PNG.
//
// Besides the subtitle the screen holds one thing: paper, ink, a serif headline, a real photograph, a
// highlighter stroke. Motion is one movement at a time, an ease-out that settles, then stillness.
//
// 9:16 (1080×1920):
//   - y 0..220 and y 1510..1920 are covered by the platform; the right action rail covers x > 904 below y 840.
//   - Shell (series mark, AI label) just under the top safe line; the pinned question under it.
//   - The focal element is centred in the band y 360..1300 inside the column x 176..904, which keeps it clear
//     of the rail on both halves of the band.
//   - Subtitles: one line whose bottom edge sits at y 1500.
//   - Cover Golden Core x 64..1016, y 350..1500 stays whole in the 9:16, 3:4 and 6:7 crops.
// 16:9 (1920×1080) uses the same beat markup, scaled through `Layout`; only the chain, the contrast pair and
// the photo clipping turn sideways.
import { SITE } from "@aihot/site";
import {
  WECHAT_VIDEO_AI_NOTICE,
  WECHAT_VIDEO_SERIES,
  type DailyPlatePalette,
  type ResolvedVisualAsset,
  type StoryboardBeat,
  type SubtitleClip,
  type VideoCutTiming,
  type VideoVisualStyle,
  type VisualBeatType,
  type WechatVideoRenderSpec,
} from "@aihot/contracts/question-video";
import { WECHAT_THEMES } from "./wechat.ts";
import {
  escapeHtml,
  mergeSubtitlesForLandscape,
  renderWordSafeHtml,
  SUBTITLE_MAX_EM_16X9,
  visualWidth,
} from "./wechat-video-subtitles.ts";

export type VideoAspect = "9:16" | "16:9";
export const VIDEO_SIZE = { width: 1080, height: 1920 } as const;
export const VIDEO_SIZE_16X9 = { width: 1920, height: 1080 } as const;
export const COVER_3X4_CROP = { width: 1080, height: 1440, x: 0, y: 240 } as const;

export const SAFE_ZONES = {
  top: 220,
  left: 52,
  right: 52,
  /** Symmetric content column x 52..1028; subtitles and the shell use its full width. */
  contentWidth: 976,
  /** WeChat Channels right action rail: this wide, from `actionRailYStart` down. */
  rightAction: 176,
  actionRailYStart: 840,
  bottom: 410,
  subtitleBottom: 420,
} as const;

export const SAFE_ZONES_16X9 = {
  top: 44,
  left: 72,
  right: 72,
  bottom: 34,
  contentWidth: 1776,
  stageTop: 180,
  stageBottom: 880,
  subtitleBottom: 56,
} as const;

export interface CompositionFonts {
  sans400: string;
  sans700: string;
  /** Optional local Chinese bold serif for editorial_plate headlines. */
  serifBold?: string;
  /** Latin display serif, used for the quotation marks. */
  displaySerif?: string;
  /** Display numerals for the number reveal. */
  displayNumerals?: string;
}

export interface VideoCompositionOptions {
  /** "9:16" = 1080×1920 (default), "16:9" = 1920×1080. */
  aspect?: VideoAspect;
  /** "editorial_plate" = morning paper in the daily plate's palette (default), "obsidian" = dark. */
  visualStyle?: VideoVisualStyle;
  /** Paths of the font files inside the HyperFrames project. */
  fonts: CompositionFonts;
  /** Local vendored GSAP script path/URL (never a remote CDN). */
  gsapSrc?: string;
  /** Resolved visual assets keyed by beat.id; evidence_shot and picture_beat show them. */
  assets?: Record<string, ResolvedVisualAsset | null | undefined>;
  /** Frame rate written to data-fps (default 30). */
  fps?: number;
}

export interface CoverRenderOptions {
  /** "9:16" = 1080×1920 with the 3:4/6:7 Golden Core (default), "16:9" = 1920×1080 thumbnail. */
  aspect?: VideoAspect;
  visualStyle?: VideoVisualStyle;
  fonts: CompositionFonts;
  /** Daily plate artwork, used when there is no cover art. */
  plateSrc?: string | null;
  coverAsset?: { src: string; aspectRatio?: number } | null;
}

// ── Palette ─────────────────────────────────────────────────────────────────────

/** Morning paper palette used when the spec carries no plate palette. */
const FALLBACK_EDITORIAL_PALETTE: DailyPlatePalette = {
  paperBg: "#faf0f2",
  panelBg: "#fffafb",
  ink: "#23191d",
  inkMuted: "#68555c",
  accent: "#9a435c",
  accentSoft: "#f3dfe5",
  skyDark: "#152a38",
  skyInk: "#f4f7fa",
  line: "#e5d2d8",
  mood: "warm",
};

const OBSIDIAN: Record<WechatVideoRenderSpec["theme"], { bg: string; panel: string; ink: string; muted: string }> = {
  amber: { bg: "#0c0907", panel: "#17110b", ink: "#f7f0e2", muted: "#b8ad9b" },
  ink: { bg: "#101215", panel: "#1a1d22", ink: "#f4f6f8", muted: "#a7aeb8" },
  blue: { bg: "#08101c", panel: "#101c2f", ink: "#f0f5fc", muted: "#9fb0c7" },
};

interface Palette {
  dark: boolean;
  bg: string;
  panel: string;
  ink: string;
  muted: string;
  line: string;
  accent: string;
  /** Highlighter band behind words. */
  hl: string;
  /** `cool_analytical` beats and the caveat. */
  coolAccent: string;
  coolHl: string;
  coolInk: string;
  /** `heat_alert` beats. */
  heatAccent: string;
  heatHl: string;
  alert: string;
  subBg: string;
  subInk: string;
  subUpcoming: string;
  subKw: string;
  /** Wordmark slash gradient. */
  slash: readonly [string, string, string];
}

function rgbOf(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})/i.exec(hex.trim());
  const n = m ? Number.parseInt(m[1]!, 16) : 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function hexOf(rgb: readonly number[]): string {
  return `#${rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("")}`;
}

/** Blends `a` toward `b`; `weight` is b's share. */
function mix(a: string, b: string, weight: number): string {
  const x = rgbOf(a);
  const y = rgbOf(b);
  return hexOf(x.map((v, i) => v + (y[i]! - v) * weight));
}

function luminance(hex: string): number {
  const [r, g, b] = rgbOf(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Moves `fg` toward white or black (away from `bg`) until it reaches the contrast ratio. */
function legibleOn(fg: string, bg: string, ratio = 4.5): string {
  const toward = luminance(bg) > 0.4 ? "#000000" : "#ffffff";
  let out = fg;
  for (let step = 1; step <= 10 && contrast(out, bg) < ratio; step++) out = mix(fg, toward, step / 10);
  return out;
}

function resolveVisualStyle(spec: WechatVideoRenderSpec, explicit?: VideoVisualStyle): VideoVisualStyle {
  return explicit ?? spec.visualStyle ?? "editorial_plate";
}

function resolvePalette(spec: WechatVideoRenderSpec, style: VideoVisualStyle): Palette {
  if (style === "editorial_plate") {
    const p = spec.plate?.palette ?? FALLBACK_EDITORIAL_PALETTE;
    const coolAccent = legibleOn(mix(p.accent, p.skyDark, 0.65), p.paperBg);
    const heatAccent = legibleOn(mix(p.accent, "#c2410c", 0.5), p.paperBg);
    const subInk = "#faf6f0";
    return {
      dark: false,
      bg: p.paperBg,
      panel: p.panelBg,
      ink: p.ink,
      muted: p.inkMuted,
      line: p.line,
      accent: p.accent,
      hl: mix(p.accent, p.paperBg, 0.74),
      coolAccent,
      coolHl: mix(coolAccent, p.paperBg, 0.78),
      coolInk: legibleOn(mix(p.inkMuted, p.skyDark, 0.55), p.paperBg, 5),
      heatAccent,
      heatHl: mix(heatAccent, p.paperBg, 0.76),
      alert: legibleOn("#b8293d", p.paperBg),
      subBg: p.ink,
      subInk,
      subUpcoming: mix(subInk, p.ink, 0.3),
      subKw: legibleOn(mix(p.accent, "#ffffff", 0.35), p.ink),
      slash: ["#e0b354", "#bc862a", "#8c5e14"],
    };
  }
  const o = OBSIDIAN[spec.theme] ?? OBSIDIAN.amber;
  const heat = (WECHAT_THEMES[spec.theme] ?? WECHAT_THEMES.amber).palette.heat;
  const accent = legibleOn(heat, o.bg);
  const coolAccent = legibleOn("#7fb2d9", o.bg);
  const heatAccent = legibleOn("#ff5a3c", o.bg);
  const subBg = "#050403";
  return {
    dark: true,
    bg: o.bg,
    panel: o.panel,
    ink: o.ink,
    muted: o.muted,
    line: mix(o.ink, o.bg, 0.8),
    accent,
    hl: mix(accent, o.bg, 0.68),
    coolAccent,
    coolHl: mix(coolAccent, o.bg, 0.72),
    coolInk: legibleOn("#a9bccb", o.bg, 5),
    heatAccent,
    heatHl: mix(heatAccent, o.bg, 0.68),
    alert: legibleOn("#ff4d3d", o.bg),
    subBg,
    subInk: o.ink,
    subUpcoming: mix(o.ink, subBg, 0.3),
    subKw: legibleOn(heat, subBg),
    slash: ["#f2d594", "#d4a24c", "#a67422"],
  };
}

// ── Layout ──────────────────────────────────────────────────────────────────────

type TypeRole =
  | "hero"
  | "answer"
  | "takeaway"
  | "belief"
  | "statement"
  | "caveat"
  | "evHead"
  | "evExcerpt"
  | "slip"
  | "guess"
  | "numLabel"
  | "cpBefore"
  | "cpAfter"
  | "picLabel"
  | "pin";

interface TypeSpec {
  max: number;
  min: number;
  lines: number;
  /** Measure width when narrower than the focal column. */
  width?: number;
}

interface Layout {
  aspect: VideoAspect;
  width: number;
  height: number;
  /** Focal column, centred on the canvas. */
  col: number;
  stageTop: number;
  stageBottom: number;
  shellTop: number;
  shellSide: number;
  shellFont: number;
  pinTop: number;
  pinHeight: number;
  labelTop: number;
  /** Paper fade over the top of a full-bleed picture, under the shell and the pinned question. */
  fade: number;
  subBottom: number;
  subSide: number;
  /** Right edge no subtitle crosses (the action rail in 9:16). */
  subRight: number;
  subFont: number;
  subMax: number;
  numMax: number;
  stepLabel: number;
  type: Record<TypeRole, TypeSpec>;
}

const LAYOUT_9X16: Layout = {
  aspect: "9:16",
  width: VIDEO_SIZE.width,
  height: VIDEO_SIZE.height,
  // Centred on x = 540 and ending where the action rail begins (x = 904).
  col: 2 * (VIDEO_SIZE.width - SAFE_ZONES.rightAction - VIDEO_SIZE.width / 2),
  stageTop: 360,
  stageBottom: 1300,
  shellTop: SAFE_ZONES.top + 12,
  shellSide: SAFE_ZONES.left,
  shellFont: 28,
  pinTop: SAFE_ZONES.top + 70,
  pinHeight: 58,
  labelTop: 420,
  fade: 520,
  subBottom: SAFE_ZONES.subtitleBottom,
  subSide: SAFE_ZONES.left,
  subRight: VIDEO_SIZE.width - SAFE_ZONES.rightAction,
  subFont: 52,
  subMax: SAFE_ZONES.contentWidth,
  numMax: 250,
  stepLabel: 64,
  type: {
    hero: { max: 96, min: 64, lines: 3 },
    answer: { max: 88, min: 60, lines: 3 },
    takeaway: { max: 84, min: 58, lines: 3 },
    belief: { max: 68, min: 48, lines: 2 },
    statement: { max: 80, min: 56, lines: 2 },
    caveat: { max: 60, min: 44, lines: 2 },
    evHead: { max: 56, min: 42, lines: 2 },
    evExcerpt: { max: 38, min: 30, lines: 3 },
    slip: { max: 56, min: 40, lines: 4, width: 624 },
    guess: { max: 64, min: 44, lines: 1 },
    numLabel: { max: 48, min: 34, lines: 2 },
    cpBefore: { max: 64, min: 44, lines: 2 },
    cpAfter: { max: 84, min: 56, lines: 2 },
    picLabel: { max: 48, min: 34, lines: 1, width: SAFE_ZONES.contentWidth - 160 },
    pin: { max: 34, min: 24, lines: 1, width: SAFE_ZONES.contentWidth - 120 },
  },
};

const LAYOUT_16X9: Layout = {
  aspect: "16:9",
  width: VIDEO_SIZE_16X9.width,
  height: VIDEO_SIZE_16X9.height,
  col: 1360,
  stageTop: SAFE_ZONES_16X9.stageTop,
  stageBottom: SAFE_ZONES_16X9.stageBottom,
  shellTop: SAFE_ZONES_16X9.top,
  shellSide: SAFE_ZONES_16X9.left,
  shellFont: 26,
  pinTop: SAFE_ZONES_16X9.top + 58,
  pinHeight: 52,
  labelTop: 210,
  fade: 300,
  subBottom: SAFE_ZONES_16X9.subtitleBottom,
  subSide: 120,
  subRight: VIDEO_SIZE_16X9.width - 120,
  subFont: 44,
  subMax: 1580,
  numMax: 260,
  stepLabel: 56,
  type: {
    hero: { max: 108, min: 68, lines: 2 },
    answer: { max: 96, min: 64, lines: 2 },
    takeaway: { max: 92, min: 60, lines: 2 },
    belief: { max: 76, min: 52, lines: 2 },
    statement: { max: 88, min: 60, lines: 2 },
    caveat: { max: 64, min: 46, lines: 2 },
    evHead: { max: 56, min: 42, lines: 2, width: 484 },
    evExcerpt: { max: 36, min: 28, lines: 4, width: 484 },
    slip: { max: 60, min: 42, lines: 3, width: 1100 },
    guess: { max: 64, min: 44, lines: 1 },
    numLabel: { max: 48, min: 34, lines: 1 },
    cpBefore: { max: 64, min: 44, lines: 2, width: 620 },
    cpAfter: { max: 84, min: 56, lines: 2, width: 620 },
    picLabel: { max: 52, min: 36, lines: 1, width: 1300 },
    pin: { max: 32, min: 24, lines: 1, width: 1400 },
  },
};

/** Font size at which `text` fills at most `lines` lines of the role's measure (word-safe wrapping leaves slack). */
function fit(layout: Layout, role: TypeRole, text: string): number {
  const spec = layout.type[role];
  const em = Math.max(1, visualWidth(text.trim()));
  const px = Math.floor(((spec.width ?? layout.col) * spec.lines * (spec.lines > 1 ? 0.86 : 0.98)) / em);
  return Math.max(spec.min, Math.min(spec.max, px));
}

interface Head {
  /** One rendered part per forced line; a single part wraps on its own. */
  parts: string[];
  px: number;
  lines: number;
}

/** Splits after Chinese clause punctuation (never inside "199,784" or "0.33"). */
function clausesOf(text: string): string[] {
  return text.trim().split(/(?<=[，。？！；：?!])\s*/u).filter((c) => c.trim());
}

/** Best split of `clauses` into `k` consecutive lines: the one whose widest line is narrowest. */
function groupClauses(clauses: readonly string[], k: number): { lines: string[]; widest: number } {
  if (k <= 1) return { lines: [clauses.join("")], widest: visualWidth(clauses.join("")) };
  let best: { lines: string[]; widest: number } | null = null;
  for (let cut = 1; cut <= clauses.length - (k - 1); cut++) {
    const head = clauses.slice(0, cut).join("");
    const rest = groupClauses(clauses.slice(cut), k - 1);
    const widest = Math.max(visualWidth(head), rest.widest);
    if (!best || widest < best.widest) best = { lines: [head, ...rest.lines], widest };
  }
  return best!;
}

/**
 * Sets a headline as a designer would: one line per clause when every clause fits at a readable size,
 * otherwise balanced word-safe wrapping at the size that fills the role's lines.
 */
function headline(
  layout: Layout,
  role: TypeRole,
  text: string,
  opts: { highlightWords?: readonly string[]; marked?: boolean; reserveEm?: number } = {},
): Head {
  const spec = layout.type[role];
  const measure = (spec.width ?? layout.col) * 0.97;
  const reserve = opts.reserveEm ?? 0;
  const render = (s: string) => (opts.marked ? markedHtml(s) : renderWordSafeHtml(s, { highlightWords: opts.highlightWords }));
  const clauses = clausesOf(text);
  let pick: { lines: string[]; px: number } | null = null;
  for (let k = 1; k <= Math.min(spec.lines, clauses.length); k++) {
    const g = groupClauses(clauses, k);
    const px = Math.min(spec.max, Math.floor(measure / Math.max(1, g.widest + reserve)));
    if (px >= spec.min && (!pick || px > pick.px)) pick = { lines: g.lines, px };
  }
  if (pick) return { parts: pick.lines.map(render), px: pick.px, lines: pick.lines.length };
  const px = fit(layout, role, text);
  return { parts: [render(text.trim())], px, lines: Math.min(spec.lines, Math.ceil(((visualWidth(text) + reserve) * px) / measure)) };
}

/** Width of a figure in the display numerals, in em. */
function numeralEm(value: string): number {
  let em = 0;
  for (const ch of value) {
    if (/[0-9]/.test(ch)) em += 0.5;
    else if (/[.,:·]/.test(ch)) em += 0.26;
    else if (/[%×+\-/]/.test(ch)) em += 0.62;
    else if (/[A-Za-z]/.test(ch)) em += 0.56;
    else if (/\s/.test(ch)) em += 0.25;
    else em += 1;
  }
  return Math.max(1, em);
}

// ── Brand ───────────────────────────────────────────────────────────────────────

/** The site wordmark (e/acc): upright text with a brass slash, as on the site. */
function wordmarkHtml(): string {
  const slash = SITE.name.indexOf("/");
  if (slash > 0 && slash < SITE.name.length - 1) {
    return `<span class="wordmark" aria-label="${escapeHtml(SITE.name)}" role="img">${escapeHtml(SITE.name.slice(0, slash))}<span class="wordmark-slash">/</span>${escapeHtml(SITE.name.slice(slash + 1))}</span>`;
  }
  return `<span class="wordmark" aria-label="${escapeHtml(SITE.name)}" role="img">${escapeHtml(SITE.name)}</span>`;
}

function wordmarkCss(p: Palette): string {
  return `.wordmark { font-family: "Avenir Next", "SF Pro Display", "Inter", "Helvetica Neue", var(--font-sans); font-weight: 600;
  display: inline-flex; align-items: baseline; line-height: 1; letter-spacing: -0.03em; white-space: nowrap; color: var(--ink); }
.wordmark-slash { display: inline-block; margin-inline: 0.06em; font-weight: 500; color: ${p.slash[1]};
  background: linear-gradient(160deg, ${p.slash[0]} 8%, ${p.slash[1]} 56%, ${p.slash[2]} 100%);
  -webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent; }`;
}

function fontFaceCss(fonts: CompositionFonts): string {
  const rules = [
    `@font-face { font-family: "Noto Sans SC"; font-weight: 400; font-style: normal; src: url("${escapeHtml(fonts.sans400)}"); }`,
    `@font-face { font-family: "Noto Sans SC"; font-weight: 700; font-style: normal; src: url("${escapeHtml(fonts.sans700)}"); }`,
  ];
  if (fonts.serifBold) {
    rules.push(`@font-face { font-family: "Editorial Serif SC"; font-weight: 700 900; font-style: normal; src: url("${escapeHtml(fonts.serifBold)}"); }`);
  }
  if (fonts.displaySerif) {
    rules.push(`@font-face { font-family: "Instrument Serif"; font-weight: 400; font-style: italic; src: url("${escapeHtml(fonts.displaySerif)}") format("woff2"); }`);
  }
  if (fonts.displayNumerals) {
    rules.push(`@font-face { font-family: "Big Shoulders Display"; font-weight: 800; font-style: normal; src: url("${escapeHtml(fonts.displayNumerals)}") format("woff2"); }`);
  }
  return rules.join("\n");
}

function fontVarsCss(style: VideoVisualStyle): string {
  return `--font-sans: "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  --font-serif-zh: "Editorial Serif SC", "Songti SC", "Noto Serif SC", "STSong", Georgia, serif;
  --font-head: ${style === "editorial_plate" ? "var(--font-serif-zh)" : "var(--font-sans)"};
  --font-quote: "Instrument Serif", Georgia, var(--font-serif-zh);
  --font-num: "Big Shoulders Display", "Noto Sans SC", sans-serif;`;
}

/** Paper grain (static texture, no motion). */
const GRAIN_URL = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='180' height='180' filter='url(%23n)'/%3E%3C/svg%3E")`;

const t = (n: number) => Math.max(0, n).toFixed(3);

const SUB_PAD_X = 28;

// ── Beat plan (timing decided here, applied by the page script) ─────────────────

const ENTER = 0.5;
const EXIT = 0.24;
const TRAVEL = 0.55;
/** The struck belief: strike sweep, then the line leaves before the turn's element enters. */
const STRIKE = 0.36;
const CARRY_OUT_AT = STRIKE + 0.2;
const CARRY_ENTER_AT = STRIKE + 0.44;

interface BeatPlan {
  idx: number;
  type: VisualBeatType;
  start: number;
  end: number;
  /** Focal entrance; null on the first frame of the episode. */
  enterAt: number | null;
  /** Focal exit; null when the element holds (last beat), travels (question) or is carried (belief). */
  exitAt: number | null;
  /** The question travels up into the pinned line at the end of its beat. */
  travel: boolean;
  /** First turn after the belief: the belief line is struck through, then leaves. */
  carry: boolean;
  /** A photograph or full-bleed picture to push into slowly. */
  push: boolean;
  /** Highlighter sweep / guess strike / contrast "after" / answer underline / caveat rule. */
  markAt: number | null;
  /** number_reveal: the figure lands. */
  revealAt: number | null;
  /** number_reveal: how far below its resting place the lone guess sits before the figure lands. */
  guessShift: number;
  /** mechanism_steps: when each step lights. */
  steps: number[];
}

interface Picture {
  kind: "image" | "video";
  src: string;
  document: boolean;
  credit: string | null;
}

/** The picture an evidence_shot or picture_beat shows: its resolved asset, else the source image. */
function pictureFor(beat: StoryboardBeat, asset: ResolvedVisualAsset | null | undefined): Picture | null {
  if (beat.type !== "evidence_shot" && beat.type !== "picture_beat") return null;
  if (asset?.src && (asset.kind === "image" || beat.type === "picture_beat")) {
    return { kind: asset.kind, src: asset.src, document: !!asset.isDocumentOrChart, credit: asset.credit?.trim() || null };
  }
  const url = beat.sourceImageUrl?.trim();
  return url ? { kind: "image", src: url, document: false, credit: null } : null;
}

const NUM_GUESS_GAP = 24;
const NUM_LABEL_GAP = 18;

function numberMetrics(layout: Layout, metric: NonNullable<StoryboardBeat["metric"]>): { figurePx: number; label: Head } {
  return {
    figurePx: Math.min(layout.numMax, Math.floor((layout.col * 0.84) / numeralEm(metric.value))),
    label: headline(layout, "numLabel", metric.label),
  };
}

/** When the figure is spoken, from the subtitle tokens of the beat. A range ("53–96") is said one bound at a time, so it lands on its first number. */
function spokenAt(beatId: string, value: string, subtitles: readonly SubtitleClip[]): number | null {
  const norm = (s: string) => s.replace(/[\s,，]/g, "").toLowerCase();
  const shown = norm(value);
  for (const needle of [shown.slice(0, 3), shown.match(/\d+(?:\.\d+)?/)?.[0] ?? ""]) {
    if (!needle) continue;
    for (const clip of subtitles) {
      if (clip.beatId !== beatId) continue;
      const tok = clip.tokens.find((k) => norm(k.text).includes(needle));
      if (tok) return tok.at;
    }
  }
  return null;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function planBeats(
  spec: WechatVideoRenderSpec,
  timing: VideoCutTiming,
  layout: Layout,
  pictures: ReadonlyMap<string, Picture | null>,
  hasPin: boolean,
): BeatPlan[] {
  const byId = new Map(timing.beats.map((b) => [b.beatId, b]));
  const timed = spec.beats.flatMap((beat, idx) => {
    const bt = byId.get(beat.id);
    return bt ? [{ beat, idx, bt }] : [];
  });
  const firstTurn = timed.findIndex(({ beat }) => beat.section === "turn");
  return timed.map(({ beat, idx, bt }, k) => {
    const prev = timed[k - 1]?.beat;
    const next = timed[k + 1]?.beat;
    const last = k === timed.length - 1;
    const carry = k === firstTurn && prev?.type === "belief_card";
    const base = carry ? bt.start + CARRY_ENTER_AT : bt.start;
    const spoken = Math.max(0.4, bt.audioEnd - bt.audioStart);
    const picture = pictures.get(beat.id) ?? null;
    const plan: BeatPlan = {
      idx,
      type: beat.type,
      start: bt.start,
      end: bt.end,
      enterAt: k === 0 ? null : base,
      exitAt: null,
      travel: false,
      carry,
      push: !!picture && picture.kind === "image",
      markAt: null,
      revealAt: null,
      guessShift: 0,
      steps: [],
    };
    switch (beat.type) {
      case "question_card":
        plan.travel = hasPin && !last;
        break;
      case "evidence_shot":
        if (beat.sourceEvidence?.highlightExcerpt?.trim() || (picture?.document && beat.sourceEvidence?.focusBand)) {
          plan.markAt = (plan.enterAt ?? bt.start) + 0.7;
        }
        break;
      case "number_reveal": {
        // The guess sits alone until the real figure is said, then steps aside for it.
        if (beat.metric?.guess?.trim()) {
          const enter = plan.enterAt ?? bt.start;
          const said = spokenAt(beat.id, beat.metric.value, timing.subtitles);
          plan.revealAt = clamp(said ?? bt.audioStart + 0.35, enter + 1.1, Math.max(enter + 1.1, bt.end - 1.2));
          plan.markAt = plan.revealAt - 0.42;
          const m = numberMetrics(layout, beat.metric);
          // Half of what sits under the guess (gap, figure, label), so the lone guess reads centred.
          plan.guessShift = Math.round((NUM_GUESS_GAP + m.figurePx * 0.92 + NUM_LABEL_GAP + m.label.px * 1.3 * m.label.lines) / 2);
        }
        break;
      }
      case "contrast_pair": {
        const enter = plan.enterAt ?? bt.start;
        plan.markAt = clamp((bt.audioStart + bt.audioEnd) / 2 - 0.15, enter + 0.9, Math.max(enter + 0.9, bt.end - 0.9));
        break;
      }
      case "mechanism_steps": {
        const n = Math.max(1, Math.min(4, beat.steps?.length ?? 0));
        const first = (plan.enterAt ?? bt.start) + 0.35;
        plan.steps = Array.from({ length: n }, (_, i) => Math.max(first, bt.audioStart + (spoken * i) / n + 0.05));
        break;
      }
      case "picture_beat":
        if (picture && plan.enterAt !== null) plan.enterAt = bt.start + 0.3;
        break;
      case "answer_card":
        // The voice starts after a deliberate silence; the answer lands with it.
        plan.enterAt = Math.max(bt.audioStart, bt.start + 0.3);
        plan.markAt = plan.enterAt + 0.35;
        break;
      case "caveat_card":
        plan.markAt = (plan.enterAt ?? bt.start) + 0.15;
        break;
      default:
        break;
    }
    const holds = last || plan.travel || (beat.type === "belief_card" && next?.section === "turn" && k + 1 === firstTurn);
    if (!holds) plan.exitAt = Math.max((plan.enterAt ?? bt.start) + ENTER, bt.end - EXIT);
    return plan;
  });
}

// ── Beat markup (shared by both aspects) ────────────────────────────────────────

/** Word-safe tokens that each carry a mark (highlighter band or strike line) for a left-to-right sweep. */
function markedHtml(text: string): string {
  return renderWordSafeHtml(text)
    .replace(/<span class="(tk[^"]*)">/g, '<span class="$1"><i class="mk"></i>')
    // Marked spaces keep the stroke continuous between words.
    .replace(/<\/span> <span/g, '</span><span class="tk"><i class="mk"></i>&nbsp;</span><span');
}

function lines(parts: readonly string[]): string {
  return parts.length === 1 ? parts[0]! : parts.map((l) => `<span class="ln">${l}</span>`).join("");
}

function sourceCredit(beat: StoryboardBeat): string {
  const ev = beat.sourceEvidence;
  if (!ev) return "";
  const domain = ev.domain && ev.domain !== ev.sourceName ? ev.domain : "";
  return [ev.sourceName, domain, ev.firstParty ? "一手" : ""].filter(Boolean).join(" · ");
}

function beliefLine(beat: StoryboardBeat, spec: WechatVideoRenderSpec, layout: Layout): string {
  const h = headline(layout, "belief", beat.headline.trim() || spec.belief, { marked: true, reserveEm: 0.8 });
  const parts = [...h.parts];
  parts[0] = `<span class="qm">“</span>${parts[0]}`;
  parts[parts.length - 1] = `${parts[parts.length - 1]}<span class="qm">”</span>`;
  return `<p class="belief head strike" style="font-size:${h.px}px">${lines(parts)}</p>`;
}

/** A centred single statement, used whenever a beat has nothing but its headline to show. */
function statement(layout: Layout, text: string, hl: readonly string[]): string {
  const h = headline(layout, "statement", text, { highlightWords: hl });
  return stage(`<p class="focal head statement" style="font-size:${h.px}px">${lines(h.parts)}</p>`);
}

function stage(inner: string): string {
  return `<div class="stage">${inner}</div>`;
}

function beatHtml(
  beat: StoryboardBeat,
  spec: WechatVideoRenderSpec,
  layout: Layout,
  picture: Picture | null,
  carriedBelief: string | null,
): string {
  const hl = beat.highlightKeywords;
  const title = beat.headline.trim();
  const carry = carriedBelief ? `<div class="stage carry">${carriedBelief}</div>` : "";
  const head = (role: TypeRole, text: string, cls: string, tag = "div", words: readonly string[] = hl) => {
    const h = headline(layout, role, text, { highlightWords: words });
    return `<${tag} class="${cls}" style="font-size:${h.px}px">${lines(h.parts)}</${tag}>`;
  };

  switch (beat.type) {
    case "question_card":
      return stage(head("hero", title || spec.question, "focal head q-hero", "h1"));

    case "belief_card":
      return stage(`<div class="focal">${beliefLine(beat, spec, layout)}</div>`);

    case "evidence_shot": {
      const credit = sourceCredit(beat);
      const excerpt = beat.sourceEvidence?.highlightExcerpt?.trim() ?? "";
      if (picture) {
        const band = picture.document ? beat.sourceEvidence?.focusBand : undefined;
        return `${carry}${stage(`<figure class="focal evidence has-photo">
          <div class="ev-photo${picture.document ? " doc" : ""}"><div class="ev-frame">
            <img class="ev-img" src="${escapeHtml(picture.src)}" alt="">
            ${band ? `<i class="ev-band" style="top:${clamp(band.yPct, 0, 90)}%;height:${clamp(band.hPct, 6, 60)}%"></i>` : ""}
          </div></div>
          <figcaption class="ev-text">
            ${credit ? `<div class="ev-credit">${escapeHtml(credit)}</div>` : ""}
            ${title ? head("evHead", title, "ev-head head", "h2") : ""}
            ${excerpt ? `<p class="ev-excerpt" style="font-size:${fit(layout, "evExcerpt", excerpt)}px">${markedHtml(excerpt)}</p>` : ""}
          </figcaption>
        </figure>`)}`;
      }
      // No picture: the source itself, set as a clipped slip.
      return `${carry}${stage(`<figure class="focal evidence slip">
        ${excerpt
          ? `<blockquote class="slip-text head" style="font-size:${fit(layout, "slip", excerpt)}px">${markedHtml(excerpt)}</blockquote>`
          : head("slip", title, "slip-text head", "blockquote")}
        ${credit ? `<figcaption class="ev-credit">${escapeHtml(credit)}</figcaption>` : ""}
      </figure>`)}`;
    }

    case "number_reveal": {
      const m = beat.metric;
      if (!m) return `${carry}${title ? statement(layout, title, hl) : ""}`;
      const { figurePx, label } = numberMetrics(layout, m);
      const guess = m.guess?.trim();
      return `${carry}${stage(`<div class="focal num${m.sentiment === "alert" ? " alert" : ""}">
        ${guess ? `<div class="num-guess head strike" style="font-size:${fit(layout, "guess", guess)}px">${markedHtml(guess)}</div>` : ""}
        <div class="num-main">
          <div class="num-value"><span class="num-figure" style="font-size:${figurePx}px">${escapeHtml(m.value)}</span>${m.unit ? `<span class="num-unit">${escapeHtml(m.unit)}</span>` : ""}</div>
          <div class="num-label" style="font-size:${label.px}px">${lines(label.parts)}</div>
        </div>
      </div>`)}`;
    }

    case "contrast_pair": {
      const c = beat.comparison;
      if (!c) return `${carry}${title ? statement(layout, title, hl) : ""}`;
      return `${carry}${stage(`<div class="focal contrast">
        <div class="cp cp-before">
          <div class="cp-label">${escapeHtml(c.beforeLabel)}</div>
          ${head("cpBefore", c.beforeText, "cp-text head", "div", [])}
        </div>
        <i class="cp-rule"></i>
        <div class="cp cp-after">
          <div class="cp-label">${escapeHtml(c.afterLabel)}</div>
          ${head("cpAfter", c.afterText, "cp-text head")}
        </div>
      </div>`)}`;
    }

    case "mechanism_steps": {
      const steps = (beat.steps ?? []).slice(0, 4);
      return `${carry}${stage(`<div class="focal chain">
        ${title ? `<div class="chain-head">${renderWordSafeHtml(title, { highlightWords: hl })}</div>` : ""}
        <ol class="steps">${steps.map((s, i) => `<li class="step">
          ${i < steps.length - 1 ? `<i class="step-link"></i>` : ""}
          <span class="step-node"><i class="step-dot"></i></span>
          <span class="step-body"><span class="step-label head">${renderWordSafeHtml(s.label)}</span>${s.note?.trim() ? `<span class="step-note">${renderWordSafeHtml(s.note.trim())}</span>` : ""}</span>
        </li>`).join("")}</ol>
      </div>`)}`;
    }

    case "picture_beat": {
      if (!picture) return `${carry}${title ? statement(layout, title, hl) : ""}`;
      const bleed = picture.kind === "image"
        ? `<div class="bleed${picture.document ? " doc" : ""}"><img class="bleed-img" src="${escapeHtml(picture.src)}" alt=""></div>`
        : "";
      const label = title || picture.credit
        ? `<div class="pic-label focal">
            ${title ? head("picLabel", title, "pic-text head", "span") : ""}
            ${picture.credit ? `<span class="pic-credit">图源 · ${escapeHtml(picture.credit)}</span>` : ""}
          </div>`
        : "";
      return `${bleed}<div class="bleed-fade"></div>${carry}${label}`;
    }

    case "answer_card":
      return stage(`<div class="focal answer">
        ${head("answer", title || spec.answer, "head answer-text", "h2")}
        <i class="answer-rule"></i>
      </div>`);

    case "caveat_card":
      return stage(`<div class="focal caveat">
        <i class="caveat-rule"></i>
        ${head("caveat", title, "caveat-text", "p")}
      </div>`);

    case "takeaway_card":
      return stage(`<figure class="focal takeaway">
        <span class="qm takeaway-mark">“</span>
        ${head("takeaway", title || spec.takeaway, "head takeaway-text", "blockquote")}
        <figcaption class="takeaway-sign">${wordmarkHtml()}<span class="sign-series">${escapeHtml(WECHAT_VIDEO_SERIES)}</span></figcaption>
      </figure>`);
  }
}

// ── Page CSS ────────────────────────────────────────────────────────────────────

function videoCss(layout: Layout, p: Palette, style: VideoVisualStyle, fonts: CompositionFonts): string {
  const L = layout;
  const colLeft = (L.width - L.col) / 2;
  const wide = L.aspect === "16:9";
  const node = 44;
  const nodeTop = Math.round((L.stepLabel * 1.26 - node) / 2);
  const stepGap = wide ? 40 : 56;
  return `${fontFaceCss(fonts)}
:root {
  ${fontVarsCss(style)}
  --bg: ${p.bg}; --panel: ${p.panel}; --ink: ${p.ink}; --muted: ${p.muted}; --line: ${p.line};
  --accent: ${p.accent}; --hl: ${p.hl}; --cool-ink: ${p.coolInk}; --alert: ${p.alert};
  --sub-bg: ${p.subBg}eb; --sub-ink: ${p.subInk}; --sub-up: ${p.subUpcoming}; --sub-kw: ${p.subKw};
  --shadow: ${p.dark ? "rgba(0,0,0,0.5)" : `${p.ink}1f`};
}
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { background: var(--bg); color: var(--ink); font-family: var(--font-sans); -webkit-font-smoothing: antialiased; }
#root { position: relative; width: ${L.width}px; height: ${L.height}px; overflow: hidden; background: var(--bg); }
.grain { position: absolute; inset: 0; z-index: 15; pointer-events: none; opacity: ${p.dark ? 0.04 : 0.03}; background-image: ${GRAIN_URL}; }
${wordmarkCss(p)}

/* Shell: series mark and the AI label, just under the top safe line */
.shell { position: absolute; z-index: 20; top: ${L.shellTop}px; left: ${L.shellSide}px; right: ${L.shellSide}px; height: ${Math.round(L.shellFont * 1.6)}px;
  display: flex; align-items: center; justify-content: space-between; }
.shell-mark { display: flex; align-items: center; gap: ${Math.round(L.shellFont * 0.5)}px; }
.shell-mark .wordmark { font-size: ${Math.round(L.shellFont * 1.25)}px; }
.shell-sep { width: 2px; height: ${Math.round(L.shellFont * 0.9)}px; background: var(--line); }
.shell-series { font-size: ${L.shellFont}px; font-weight: 700; letter-spacing: 0.08em; color: var(--ink); }
.ai-notice { font-size: ${L.shellFont}px; font-weight: 700; letter-spacing: 0.04em; line-height: 1; color: var(--ink);
  padding: ${Math.round(L.shellFont * 0.3)}px ${Math.round(L.shellFont * 0.5)}px; border: 2px solid var(--line); border-radius: 8px; background: var(--panel); }

/* The pinned question */
.pin { position: absolute; z-index: 20; left: 0; right: 0; top: ${L.pinTop}px; height: ${L.pinHeight}px; display: flex; justify-content: center; opacity: 0; }
.pin-chip { display: inline-flex; align-items: center; gap: 14px; height: 100%; padding: 0 22px 0 8px; border-radius: 10px;
  background: var(--panel); border: 1.5px solid var(--line); white-space: nowrap; }
.pin-q { display: inline-flex; align-items: center; justify-content: center; width: ${L.pinHeight - 16}px; height: ${L.pinHeight - 16}px; border-radius: 7px;
  background: var(--accent); color: var(--panel); font-size: ${Math.round((L.pinHeight - 16) * 0.62)}px; font-weight: 700; }
.pin-text { font-family: var(--font-head); font-weight: 700; color: var(--ink); }

/* Beats */
.beat { position: absolute; inset: 0; z-index: 10; }
.mood-cool_analytical, .t-caveat_card { --accent: ${p.coolAccent}; --hl: ${p.coolHl}; }
.mood-heat_alert { --accent: ${p.heatAccent}; --hl: ${p.heatHl}; }
.stage { position: absolute; left: ${colLeft}px; width: ${L.col}px; top: ${L.stageTop}px; height: ${L.stageBottom - L.stageTop}px;
  display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; }
.focal { max-width: 100%; }
.head { font-family: var(--font-head); font-weight: 700; line-height: 1.26; letter-spacing: 0.01em; color: var(--ink); text-wrap: balance; }
.tk { display: inline-block; position: relative; z-index: 0; }
.tk.hl { color: var(--accent); }
.ln { display: block; white-space: nowrap; }
.mk { position: absolute; z-index: -1; left: -0.05em; right: -0.05em; top: 50%; height: 40%; background: var(--hl); transform: scaleX(0); transform-origin: 0 50%; }
.strike .mk { z-index: 1; top: 54%; height: 0.075em; background: var(--accent); border-radius: 0.04em; }
.qm { font-family: var(--font-quote); font-style: italic; font-weight: 400; color: var(--accent); }

.q-hero { line-height: 1.22; }
.belief { font-weight: 400; color: var(--muted); }
.belief .qm { margin: 0 0.06em; }
.carry { z-index: 1; }
.statement { line-height: 1.28; }

.evidence.has-photo { width: ${L.col}px; display: flex; flex-direction: ${wide ? "row" : "column"}; align-items: ${wide ? "center" : "stretch"}; gap: ${wide ? 56 : 22}px; text-align: left; }
.ev-photo { ${wide ? `flex: 0 0 ${L.col - 56 - (L.type.evHead.width ?? 0)}px;` : ""} padding: 12px; background: var(--panel); border: 1px solid var(--line); box-shadow: 0 18px 44px var(--shadow); }
.ev-frame { position: relative; overflow: hidden; aspect-ratio: 16 / 10; background: var(--bg); }
.ev-img { display: block; width: 100%; height: 100%; object-fit: cover; transform-origin: 50% 42%; }
.ev-photo.doc .ev-img { object-fit: contain; }
.ev-band { position: absolute; left: 0; right: 0; background: var(--hl); mix-blend-mode: multiply; transform-origin: 0 50%; }
.ev-text { display: flex; flex-direction: column; gap: 14px; ${wide ? "flex: 1;" : ""} }
.ev-credit { font-size: ${wide ? 24 : 26}px; font-weight: 700; letter-spacing: 0.06em; color: var(--muted); }
.ev-excerpt { font-family: var(--font-head); font-weight: 400; line-height: 1.5; color: var(--ink); text-wrap: pretty; }
.slip { max-width: ${L.type.slip.width ?? L.col}px; padding: 52px 56px 44px; background: var(--panel); border: 1px solid var(--line);
  box-shadow: 0 18px 44px var(--shadow); text-align: left; display: flex; flex-direction: column; gap: 28px; }
.slip-text { line-height: 1.45; }
.slip .ev-credit { padding-top: 22px; border-top: 1.5px solid var(--line); }

.num { display: flex; flex-direction: column; align-items: center; }
.num-guess { font-weight: 400; color: var(--muted); line-height: 1.2; margin-bottom: 24px; }
.num-main { display: flex; flex-direction: column; align-items: center; }
.num-value { display: flex; align-items: baseline; justify-content: center; gap: 0.2em; }
.num-figure { font-family: var(--font-num); font-weight: 800; line-height: 0.92; color: var(--accent); font-variant-numeric: tabular-nums; }
.num.alert .num-figure { color: var(--alert); }
.num-unit { font-size: ${wide ? 68 : 64}px; font-weight: 700; color: var(--ink); }
.num-label { margin-top: 18px; font-family: var(--font-head); font-weight: 400; line-height: 1.3; color: var(--muted); text-wrap: balance; }

.contrast { width: ${L.col}px; display: flex; flex-direction: ${wide ? "row" : "column"}; align-items: center; justify-content: center; gap: ${wide ? 64 : 44}px; }
.cp { display: flex; flex-direction: column; align-items: center; gap: 16px; ${wide ? "flex: 1;" : ""} }
.cp-label { font-size: ${wide ? 30 : 34}px; font-weight: 700; letter-spacing: 0.12em; color: var(--muted); }
.cp-before .cp-text { font-weight: 400; color: var(--muted); }
.cp-after .cp-label { color: var(--accent); }
.cp-after .cp-text { color: var(--accent); }
.cp-rule { display: block; background: var(--line); ${wide ? "width: 2px; align-self: stretch;" : "width: 140px; height: 2px;"} }

.chain { display: flex; flex-direction: column; align-items: center; gap: ${wide ? 64 : 60}px; }
.chain-head { font-size: 36px; font-weight: 700; letter-spacing: 0.06em; color: var(--muted); }
.steps { list-style: none; position: relative; display: flex; flex-direction: ${wide ? "row" : "column"}; align-items: flex-start; gap: ${stepGap}px; }
.step { position: relative; display: flex; flex-direction: ${wide ? "column" : "row"}; align-items: ${wide ? "center" : "flex-start"}; gap: ${wide ? 26 : 34}px;
  ${wide ? "width: 340px; text-align: center;" : "text-align: left;"} }
.step-node { position: relative; z-index: 1; flex: 0 0 auto; width: ${node}px; height: ${node}px; border-radius: 50%; border: 3px solid var(--accent); background: var(--bg);
  display: flex; align-items: center; justify-content: center; ${wide ? "" : `margin-top: ${nodeTop}px;`} }
.step-dot { display: block; width: ${node / 2 + 2}px; height: ${node / 2 + 2}px; border-radius: 50%; background: var(--accent); }
.step-link { position: absolute; z-index: 0; background: var(--line);
  ${wide
    ? `left: calc(50% + ${node / 2}px); top: ${node / 2 - 1}px; height: 2px; width: calc(100% + ${stepGap - node}px);`
    : `left: ${node / 2 - 1}px; top: ${nodeTop + node}px; width: 2px; height: calc(100% + ${stepGap - node}px);`} }
.step-body { display: flex; flex-direction: column; gap: 10px; }
.step-label { font-size: ${L.stepLabel}px; }
.step-note { font-size: ${wide ? 30 : 32}px; line-height: 1.35; color: var(--muted); }

.bleed { position: absolute; inset: 0; overflow: hidden; background: var(--bg); }
.bleed-img { display: block; width: 100%; height: 100%; object-fit: cover; transform-origin: 46% 44%; }
.bleed.doc { background: var(--panel); }
.bleed.doc .bleed-img { object-fit: contain; padding: ${L.fade}px ${L.shellSide}px ${L.height - L.stageBottom}px; }
.bleed-fade { position: absolute; left: 0; right: 0; top: 0; height: ${L.fade}px; z-index: 1; pointer-events: none;
  background: linear-gradient(180deg, var(--bg) 0%, var(--bg) ${Math.round(((L.pinTop + L.pinHeight) / L.fade) * 100)}%, ${p.bg}00 100%); }
.bg-video { position: absolute; inset: 0; width: 100%; height: 100%; z-index: 1; object-fit: cover; }
.pic-label { position: absolute; z-index: 2; left: ${colLeft}px; width: ${L.col}px; top: ${L.labelTop}px; display: flex; flex-direction: column; align-items: center; gap: 10px; }
.pic-text { padding: 10px 26px 12px; background: var(--panel); border: 1px solid var(--line); line-height: 1.3; }
.pic-credit { font-size: ${wide ? 20 : 22}px; font-weight: 700; letter-spacing: 0.04em; color: var(--ink); padding: 4px 12px; background: var(--panel); }

.answer { display: flex; flex-direction: column; align-items: center; gap: ${wide ? 34 : 40}px; }
.answer-text { line-height: 1.24; }
.answer-rule { display: block; width: ${wide ? 200 : 180}px; height: 8px; border-radius: 4px; background: var(--accent); transform-origin: 0 50%; }

.caveat { display: flex; flex-direction: column; align-items: center; gap: 30px; }
.caveat-rule { display: block; width: 96px; height: 2px; background: var(--accent); transform-origin: 50% 50%; }
.caveat-text { font-weight: 400; line-height: 1.45; color: var(--cool-ink); text-wrap: balance; }

.takeaway { display: flex; flex-direction: column; align-items: center; }
.takeaway-mark { font-size: ${wide ? 150 : 170}px; line-height: 0.62; height: ${wide ? 80 : 92}px; }
.takeaway-text { line-height: 1.26; }
.takeaway-sign { margin-top: ${wide ? 40 : 52}px; display: flex; align-items: center; gap: 16px; color: var(--muted); }
.takeaway-sign .wordmark { font-size: ${wide ? 32 : 36}px; color: var(--muted); }
.sign-series { font-size: ${wide ? 26 : 28}px; font-weight: 700; letter-spacing: 0.08em; padding-left: 16px; border-left: 2px solid var(--line); }

/* Subtitles: one line under the stage */
.sub { position: absolute; z-index: 30; left: ${L.subSide}px; right: ${L.subSide}px; bottom: ${L.subBottom}px; display: flex; justify-content: center; pointer-events: none; }
.sub-pill { max-width: ${L.subMax}px; padding: ${wide ? 10 : 12}px ${SUB_PAD_X}px; border-radius: 14px; background: var(--sub-bg);
  font-size: ${L.subFont}px; line-height: 1.32; font-weight: 700; letter-spacing: 0.02em; white-space: nowrap; text-align: center; }
.sub .w { display: inline-block; color: var(--sub-up); }
.sub .w.kw { color: var(--sub-kw); }
`;
}

/** Drives every beat from the plan: entrances, exits, strikes, sweeps and reveals. */
const TIMELINE_SCRIPT = `
const tl = gsap.timeline({ paused: true });
const ENTER = ${ENTER};
const EXIT = ${EXIT};
const enter = (target, at, dur) => tl.fromTo(target, { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: dur || ENTER, ease: "power3.out" }, at);
const sweep = (target, at, total) => {
  const n = document.querySelectorAll(target).length;
  if (!n) return;
  const per = total / n;
  tl.fromTo(target, { scaleX: 0 }, { scaleX: 1, duration: per, ease: "none", stagger: per }, at);
};
const first = (sel) => document.querySelector(sel);

if (D.pin) {
  tl.fromTo("#pin", { opacity: 0, y: 10 }, { opacity: 1, y: 0, duration: 0.32, ease: "power2.out" }, D.pin.start);
  tl.to("#pin", { opacity: 0, duration: EXIT, ease: "power2.in" }, D.pin.end);
}
if (D.signAt !== null) {
  tl.fromTo("#shell-mark", { opacity: 1 }, { opacity: 0, duration: 0.3, ease: "power2.in" }, D.signAt);
}

D.beats.forEach((b) => {
  const sel = "#beat-" + b.idx;
  const focal = sel + " .focal";
  const dur = Math.max(0.2, b.end - b.start);

  if (b.carry) {
    sweep(sel + " .carry .mk", b.start + 0.02, ${STRIKE});
    tl.fromTo(sel + " .carry .belief", { opacity: 1, y: 0 }, { opacity: 0, y: -14, duration: 0.24, ease: "power2.in" }, b.start + ${CARRY_OUT_AT});
  }
  if (b.push) {
    tl.fromTo(sel + " .ev-img", { scale: 1 }, { scale: 1.06, duration: dur, ease: "none" }, b.start);
    tl.fromTo(sel + " .bleed-img", { scale: 1.02, x: 0 }, { scale: 1.1, x: -20, duration: dur, ease: "none" }, b.start);
  }
  if (b.enterAt !== null && first(focal)) enter(focal, b.enterAt, b.type === "answer_card" || b.type === "takeaway_card" ? 0.6 : ENTER);

  if (b.type === "evidence_shot" && b.markAt !== null) {
    sweep(sel + " .ev-excerpt .mk", b.markAt, 0.9);
    if (first(sel + " .ev-band")) tl.fromTo(sel + " .ev-band", { scaleX: 0 }, { scaleX: 1, duration: 0.6, ease: "power2.out" }, b.markAt);
    if (first(sel + " .slip-text .mk")) sweep(sel + " .slip-text .mk", b.markAt, 1.1);
  } else if (b.type === "number_reveal" && b.revealAt !== null) {
    sweep(sel + " .num-guess .mk", b.markAt, 0.26);
    tl.fromTo(sel + " .num-guess", { y: b.guessShift, scale: 1, opacity: 1 }, { y: 0, scale: 0.8, opacity: 0.62, duration: 0.5, ease: "power3.inOut" }, b.revealAt - 0.12);
    tl.fromTo(sel + " .num-main", { opacity: 0, y: 36, scale: 0.97 }, { opacity: 1, y: 0, scale: 1, duration: 0.5, ease: "power3.out" }, b.revealAt);
  } else if (b.type === "contrast_pair" && b.markAt !== null) {
    tl.fromTo(sel + " .cp-after", { opacity: 0, y: 20 }, { opacity: 1, y: 0, duration: ENTER, ease: "power3.out" }, b.markAt);
    tl.fromTo(sel + " .cp-rule", { opacity: 0.25 }, { opacity: 1, duration: 0.3, ease: "power2.out" }, b.markAt);
  } else if (b.type === "mechanism_steps") {
    b.steps.forEach((at, k) => {
      const step = sel + " .step:nth-child(" + (k + 1) + ")";
      tl.fromTo(step, { opacity: 0.3 }, { opacity: 1, duration: 0.35, ease: "power2.out" }, at);
      tl.fromTo(step + " .step-dot", { scale: 0 }, { scale: 1, duration: 0.4, ease: "power3.out" }, at);
    });
  } else if (b.type === "answer_card" && b.markAt !== null) {
    tl.fromTo(sel + " .answer-rule", { scaleX: 0 }, { scaleX: 1, duration: 0.5, ease: "power2.out" }, b.markAt);
  } else if (b.type === "caveat_card" && b.markAt !== null) {
    tl.fromTo(sel + " .caveat-rule", { scaleX: 0 }, { scaleX: 1, duration: 0.45, ease: "power2.out" }, b.markAt);
  }

  if (b.travel && D.travel) {
    tl.to(focal, { y: D.travel.dy, scale: D.travel.scale, duration: ${TRAVEL}, ease: "power3.inOut" }, b.end - ${TRAVEL});
    tl.to(focal, { opacity: 0, duration: 0.2, ease: "power1.in" }, b.end - 0.22);
  }
  if (b.exitAt !== null && first(focal)) {
    tl.to(focal, { opacity: 0, y: -12, duration: EXIT, ease: "power2.in" }, b.exitAt);
  }
});

D.subtitles.forEach((sub, k) => {
  const el = "#sub-" + k;
  tl.fromTo(el + " .sub-pill", { opacity: 0 }, { opacity: 1, duration: 0.12, ease: "power1.out" }, sub.start);
  const words = document.querySelectorAll(el + " .w");
  sub.words.forEach((w, j) => {
    if (w.hl || !words[j]) return;
    tl.fromTo(words[j], { color: D.colors.subUp }, { color: D.colors.subInk, duration: 0.1, ease: "none" }, w.at);
  });
});

window.__timelines = window.__timelines || {};
window.__timelines["main"] = tl;
function syncClipsGlobal() {
  const now = tl.time();
  document.querySelectorAll(".clip[data-start]").forEach((el) => {
    const s = Number(el.getAttribute("data-start") || 0);
    const d = Number(el.getAttribute("data-duration") || 0);
    el.style.visibility = now >= s && now < s + d ? "visible" : "hidden";
  });
}
window.__hfSeek = (sec) => {
  tl.pause();
  tl.seek(Math.max(0, Math.min(Number(sec) || 0, D.duration)));
  syncClipsGlobal();
};

`;

// ── Video ───────────────────────────────────────────────────────────────────────

/** Builds the standalone HTML + CSS + GSAP composition for HyperFrames, in 9:16 (default) or 16:9. */
export function renderVideoCompositionHtml(
  spec: WechatVideoRenderSpec,
  timing: VideoCutTiming,
  options: VideoCompositionOptions,
): string {
  const layout = options.aspect === "16:9" ? LAYOUT_16X9 : LAYOUT_9X16;
  const style = resolveVisualStyle(spec, options.visualStyle);
  const palette = resolvePalette(spec, style);
  const fps = options.fps ?? 30;
  const assets = options.assets ?? {};

  // Landscape lines are wider: merge 9:16-chunked subtitles unless the caller already did.
  const cut = layout.aspect === "16:9"
    && timing.subtitles.every((c) => visualWidth(c.tokens.map((k) => k.text).join("")) <= 17.5)
    ? mergeSubtitlesForLandscape(timing, SUBTITLE_MAX_EM_16X9)
    : timing;

  const pictures = new Map(spec.beats.map((b) => [b.id, pictureFor(b, assets[b.id])]));
  const question = spec.question.trim();
  const plans = planBeats(spec, cut, layout, pictures, !!question);
  const planByIdx = new Map(plans.map((p) => [p.idx, p]));
  const timingById = new Map(cut.beats.map((b) => [b.beatId, b]));

  const videoNodes: string[] = [];
  const beatNodes: string[] = [];
  spec.beats.forEach((beat, idx) => {
    const plan = planByIdx.get(idx);
    const bt = timingById.get(beat.id);
    if (!plan || !bt) return;
    const dur = Math.max(0.1, bt.end - bt.start);
    const picture = pictures.get(beat.id) ?? null;
    if (beat.type === "picture_beat" && picture?.kind === "video") {
      // HyperFrames plays video only as a direct child of #root.
      videoNodes.push(`<video id="bgv-${idx}" class="clip bg-video" data-start="${t(bt.start)}" data-duration="${t(dur)}" data-track-index="0" src="${escapeHtml(picture.src)}" muted playsinline preload="auto"></video>`);
    }
    const prevBeat = spec.beats[idx - 1];
    const carried = plan.carry && prevBeat ? beliefLine(prevBeat, spec, layout) : null;
    beatNodes.push(
      `<section id="beat-${idx}" class="clip beat t-${beat.type} mood-${beat.colorMood}" data-start="${t(bt.start)}" data-duration="${t(dur)}" data-track-index="1">${beatHtml(beat, spec, layout, picture, carried)}</section>`,
    );
  });

  // The question rides at the top from the end of its beat until the takeaway.
  const questionPlan = plans.find((p) => p.type === "question_card");
  const takeawayPlan = plans.find((p) => p.type === "takeaway_card");
  const pinStart = questionPlan ? (questionPlan.travel ? questionPlan.end - 0.24 : questionPlan.end) : 0;
  const pinEnd = takeawayPlan ? takeawayPlan.start - EXIT : cut.duration;
  const pin = question && pinEnd > pinStart ? { start: pinStart, end: pinEnd } : null;
  const heroPx = headline(layout, "hero", spec.beats.find((b) => b.type === "question_card")?.headline.trim() || question).px;
  const pinPx = fit(layout, "pin", question);
  const travel = pin && questionPlan?.travel
    ? {
        dy: Math.round(layout.pinTop + layout.pinHeight / 2 - (layout.stageTop + layout.stageBottom) / 2),
        scale: Number((pinPx / heroPx).toFixed(3)),
      }
    : null;

  const subtitleNodes: string[] = [];
  const subtitles = cut.subtitles.map((clip, k) => {
    const words = clip.tokens
      .map((tok) => (/^\s+$/.test(tok.text) ? " " : `<span class="w${tok.highlight ? " kw" : ""}">${escapeHtml(tok.text)}</span>`))
      .join("");
    // A long line slides left so its right edge stays clear of the action rail.
    const pill = visualWidth(clip.tokens.map((k) => k.text).join("")) * layout.subFont * 1.02 + 2 * SUB_PAD_X;
    const shift = Math.max(0, Math.min(pill / 2 - (layout.subRight - layout.width / 2), layout.width / 2 - layout.subSide - pill / 2));
    subtitleNodes.push(
      `<div id="sub-${k}" class="clip sub" data-start="${t(clip.start)}" data-duration="${t(Math.max(0.2, clip.end - clip.start))}" data-track-index="2"${shift > 0 ? ` style="padding-right:${Math.round(2 * shift)}px"` : ""}><p class="sub-pill">${words}</p></div>`,
    );
    return {
      start: clip.start,
      words: clip.tokens.filter((tok) => !/^\s+$/.test(tok.text)).map((tok) => ({ at: tok.at, hl: !!tok.highlight })),
    };
  });

  const payload = {
    duration: cut.duration,
    beats: plans,
    pin,
    travel,
    signAt: takeawayPlan ? takeawayPlan.start : null,
    subtitles,
    colors: { subUp: palette.subUpcoming, subInk: palette.subInk },
  };

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=${layout.width}, height=${layout.height}">
<title>${escapeHtml(WECHAT_VIDEO_SERIES)} · ${escapeHtml(question)}</title>
${options.gsapSrc ? `<script src="${escapeHtml(options.gsapSrc)}"></script>` : ""}
<style>
${videoCss(layout, palette, style, options.fonts)}
</style>
</head>
<body>
<div id="root" class="${style === "editorial_plate" ? "style-editorial" : "style-obsidian"}" data-composition-id="main" data-start="0" data-width="${layout.width}" data-height="${layout.height}" data-fps="${fps}" data-duration="${t(cut.duration)}">
  ${videoNodes.join("\n  ")}
  ${beatNodes.join("\n  ")}
  <div class="grain"></div>
  <header class="shell">
    <div class="shell-mark" id="shell-mark">${wordmarkHtml()}<span class="shell-sep"></span><span class="shell-series">${escapeHtml(WECHAT_VIDEO_SERIES)}</span></div>
    <div class="ai-notice">${escapeHtml(WECHAT_VIDEO_AI_NOTICE)}</div>
  </header>
  ${pin ? `<div class="pin" id="pin"><span class="pin-chip"><span class="pin-q">问</span><span class="pin-text" style="font-size:${pinPx}px">${escapeHtml(question)}</span></span></div>` : ""}
  ${subtitleNodes.join("\n  ")}
</div>
<script>
const D = ${JSON.stringify(payload).replace(/</g, "\\u003c")};
${TIMELINE_SCRIPT}
</script>
</body>
</html>
`;
}

/** Native 16:9 (1920×1080) video. */
export function renderVideoComposition16x9Html(
  spec: WechatVideoRenderSpec,
  timing: VideoCutTiming,
  options: Omit<VideoCompositionOptions, "aspect">,
): string {
  return renderVideoCompositionHtml(spec, timing, { ...options, aspect: "16:9" });
}

// ── Cover ───────────────────────────────────────────────────────────────────────

/**
 * The cover: the question over the cover art (or the daily plate), with the small series mark. In 9:16 every
 * element sits inside the Golden Core (x 64..1016, y 350..1500), so the 3:4 and 6:7 crops keep it whole.
 */
export function renderCoverHtml(spec: WechatVideoRenderSpec, options: CoverRenderOptions): string {
  const wide = options.aspect === "16:9";
  const size = wide ? VIDEO_SIZE_16X9 : VIDEO_SIZE;
  const style = resolveVisualStyle(spec, options.visualStyle);
  const p = resolvePalette(spec, style);
  const cover = spec.cover;
  const art = options.coverAsset?.src ?? options.plateSrc ?? spec.plate?.imageUrl ?? null;
  const highlight = cover.highlightWord?.trim() ? [cover.highlightWord.trim()] : [];
  const lines = cover.headlineLines?.filter((l) => l.trim()).length === 2 ? cover.headlineLines : null;

  // Headline measure: the Golden Core width in 9:16, the left column in 16:9.
  const measure = wide ? 900 : 952;
  const maxPx = wide ? 140 : 128;
  const headPx = lines
    ? Math.min(maxPx, Math.floor((measure * 0.97) / Math.max(...lines.map((l) => visualWidth(l.trim())))))
    : Math.max(wide ? 76 : 72, Math.min(maxPx, Math.floor((measure * 2 * 0.86) / Math.max(1, visualWidth(cover.headline)))));
  const headline = lines
    ? lines.map((l) => `<span class="cov-line">${renderWordSafeHtml(l.trim(), { highlightWords: highlight })}</span>`).join("")
    : renderWordSafeHtml(cover.headline, { highlightWords: highlight });
  const fade = (dir: string) => `linear-gradient(${dir}, ${p.bg}00 0%, ${p.bg}00 38%, ${p.bg}d9 72%, ${p.bg} 100%)`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=${size.width}, height=${size.height}">
<title>${escapeHtml(WECHAT_VIDEO_SERIES)} · ${escapeHtml(cover.headline)}</title>
<style>
${fontFaceCss(options.fonts)}
:root {
  ${fontVarsCss(style)}
  --bg: ${p.bg}; --panel: ${p.panel}; --ink: ${p.ink}; --muted: ${p.muted}; --line: ${p.line}; --accent: ${p.accent}; --hl: ${p.hl};
}
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { background: var(--bg); color: var(--ink); font-family: var(--font-sans); -webkit-font-smoothing: antialiased; }
#root { position: relative; width: ${size.width}px; height: ${size.height}px; overflow: hidden; background: var(--bg); }
${wordmarkCss(p)}
.cov-art { position: absolute; ${wide ? "top: 0; bottom: 0; right: 0; width: 1240px;" : "left: 0; right: 0; top: 0; height: 1220px;"} overflow: hidden; }
.cov-art img { display: block; width: 100%; height: 100%; object-fit: cover; object-position: ${wide ? "60% 45%" : "50% 46%"}; }
.cov-art::after { content: ""; position: absolute; inset: 0; background: ${wide ? fade("270deg") : fade("180deg")}; }
.grain { position: absolute; inset: 0; pointer-events: none; opacity: ${p.dark ? 0.04 : 0.03}; background-image: ${GRAIN_URL}; }
.core { position: absolute; z-index: 2; display: flex; flex-direction: column;
  ${wide ? "left: 96px; width: 900px; top: 96px; bottom: 96px; justify-content: center;" : `left: 64px; right: 64px; top: 350px; height: 1150px; justify-content: ${art ? "flex-end" : "center"}; padding-bottom: ${art ? 40 : 0}px;`} }
.cov-mark { display: flex; align-items: center; gap: 18px; margin-bottom: ${wide ? 36 : 40}px; }
.cov-mark .wordmark { font-size: ${wide ? 44 : 46}px; }
.cov-series { font-size: ${wide ? 34 : 36}px; font-weight: 700; letter-spacing: 0.1em; color: var(--ink); padding-left: 18px; border-left: 2px solid var(--line); }
.cov-head { font-family: var(--font-head); font-weight: 700; line-height: 1.2; letter-spacing: 0.01em; color: var(--ink); text-wrap: balance; }
.cov-line { display: block; white-space: nowrap; }
.tk { display: inline-block; }
.tk.hl { color: var(--accent); box-shadow: inset 0 -0.2em 0 var(--hl); }
</style>
</head>
<body>
<div id="root" class="${style === "editorial_plate" ? "style-editorial" : "style-obsidian"}" data-composition-id="cover" data-no-timeline data-start="0" data-width="${size.width}" data-height="${size.height}" data-fps="30" data-duration="0.034">
  ${art ? `<div class="cov-art"><img src="${escapeHtml(art)}" alt=""></div>` : ""}
  <div class="grain"></div>
  <main class="core">
    <div class="cov-mark">${wordmarkHtml()}<span class="cov-series">${escapeHtml(WECHAT_VIDEO_SERIES)}</span></div>
    <h1 class="cov-head" style="font-size:${headPx}px">${headline}</h1>
  </main>
</div>
</body>
</html>
`;
}

/** Native 16:9 (1920×1080) cover thumbnail. */
export function renderCover16x9Html(
  spec: WechatVideoRenderSpec,
  options: Omit<CoverRenderOptions, "aspect">,
): string {
  return renderCoverHtml(spec, { ...options, aspect: "16:9" });
}
