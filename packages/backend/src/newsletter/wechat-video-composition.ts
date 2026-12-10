// Broadcast-grade Warm Obsidian HTML5/CSS/SVG/Video + GSAP composition engine for WeChat Channels (视频号)
// 「AI 早报」. Pure, side-effect-free builders shared 1:1 between:
//   1) scripts/wechat-video.ts (HyperFrames v0.8.162+ frame-accurate MP4 & dedicated cover PNG render)
//   2) Admin Storyboard Studio (instant 60fps interactive browser preview with safe-zone & crop overlays)
//
// Platform geometry enforced on 1080×1920 (9:16):
//   - SAFE_TOP          = 220px (clears iOS Dynamic Island + WeChat Channels top nav tabs)
//   - SAFE_BOTTOM       = 410px (clears anchor link pill, author, caption, scrubber, home bar)
//   - Full symmetric stage, masthead & centered subtitle track: x: 52..1028 (width: 976px)
//   - RIGHT_RAIL_GUIDE  = 176px below y=840 (informational preview overlay only; never squeezes cards)
//   - Dedicated Cover Golden Core locked to x: 64..1016, y: 350..1500 (100% intact in 9:16, 3:4, and 6:7)
import { readFileSync } from "node:fs";
import { EDITION_TIMES, SITE } from "@aihot/site";
import type {
  BeatComparison,
  BeatEntity,
  BeatMetric,
  BeatQuote,
  DailyPlatePalette,
  FallbackGraphic,
  ResolvedVisualAsset,
  StoryboardBeat,
  StoryRefAsset,
  SubtitleClip,
  VideoCutTiming,
  VideoReadingTelemetry,
  VideoVisualStyle,
  WechatVideoRenderSpec,
} from "@aihot/contracts/wechat-video";
import { WECHAT_COLUMN, WECHAT_THEMES } from "./wechat.ts";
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
export const COVER_6X7_CROP = { width: 1080, height: 1260, x: 0, y: 330 } as const;

export const SAFE_ZONES = {
  top: 220,
  left: 52,
  right: 52,
  rightTop: 52,
  contentWidth: 976,
  /** Informational WeChat Channels right action rail width shown only in the optional preview overlay. */
  rightAction: 176,
  /** Full symmetric content column width (x: 52..1028). */
  actionWidth: 976,
  actionRailYStart: 840,
  bottom: 410,
  subtitleBottom: 420,
} as const;

export const SAFE_ZONES_16X9 = {
  top: 48,
  left: 72,
  right: 72,
  bottom: 34,
  contentWidth: 1776,
  leftColWidth: 816,
  rightColWidth: 912,
  colGap: 48,
  stageTop: 122,
  stageBottom: 170,
  scrubberBottom: 122,
  subtitleBottom: 34,
} as const;

export interface CompositionFonts {
  sans400: string;
  sans700: string;
  /** Optional local Chinese Bold Serif font file for editorial_plate headlines & literary quotes. */
  serifBold?: string;
  displaySerif?: string;
  displayNumerals?: string;
}

export interface VideoCompositionOptions {
  /** "render" = clean HyperFrames frame-accurate output; "preview" = adds live postMessage player & safe-zone mask. */
  mode?: "render" | "preview";
  /** Output canvas aspect ratio ("9:16" = 1080×1920 vertical, "16:9" = 1920×1080 editorial split-pane landscape). Default "9:16". */
  aspect?: VideoAspect;
  /** Visual language override ("editorial_plate" = Morning Magazine twin of newsletter, "obsidian" = Warm Obsidian). */
  visualStyle?: VideoVisualStyle;
  /** Paths (in HyperFrames dir) or URLs (in preview mode) for the local broadcast font files. */
  fonts: CompositionFonts;
  /** Local vendored GSAP script path/URL (never hardcoded to a remote CDN). */
  gsapSrc?: string;
  /** Resolved GPU/source visual assets keyed by beat.id. */
  assets?: Record<string, ResolvedVisualAsset | null | undefined>;
  /** Resolved daily editorial plate artwork (shared with newsletter & daily wallpaper) for editorial_plate mode. */
  plateSrc?: string | null;
  /** Resolved cover artwork (also available as ambient backdrop on hook beat when beat has no asset). */
  coverAsset?: { src: string; aspectRatio?: number } | null;
  /** Target frame rate embedded in data-fps (default 30). */
  fps?: number;
  /** Initial WeChat Channels overlay visibility in preview mode (default true). */
  showSafeOverlay?: boolean;
}

export interface CoverRenderOptions {
  mode?: "render" | "preview";
  /** Output cover aspect ratio ("9:16" = 1080×1920 with 3:4/6:7 Golden Core, "16:9" = 1920×1080 YouTube/Bilibili/X thumbnail). Default "9:16". */
  aspect?: VideoAspect;
  visualStyle?: VideoVisualStyle;
  fonts: CompositionFonts;
  /** Resolved daily editorial plate artwork for editorial_plate cover hero showcase. */
  plateSrc?: string | null;
  coverAsset?: { src: string; aspectRatio?: number } | null;
  /** Initial crop overlay mode in preview ("9:16" | "3:4" | "6:7"). */
  cropMode?: "9:16" | "3:4" | "6:7";
}

/** Fallback morning editorial paper palette (sakura-observatory harmony) when spec.plate is absent. */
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

const WEEKDAY_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

function beijingWeekdayZh(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return "";
  const day = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay();
  return WEEKDAY_ZH[day] ?? "";
}

function editorialIssueKicker(date: string, issueNumber: number): string {
  const wd = beijingWeekdayZh(date);
  return [`${SITE.subject} 日报`, date, wd, issueNumber ? `第 ${issueNumber} 期` : ""].filter(Boolean).join(" · ");
}

function resolveVisualStyle(spec: WechatVideoRenderSpec, explicit?: VideoVisualStyle): VideoVisualStyle {
  return explicit ?? spec.visualStyle ?? "editorial_plate";
}

function resolveEditorialPalette(spec: WechatVideoRenderSpec): DailyPlatePalette {
  return spec.plate?.palette ?? FALLBACK_EDITORIAL_PALETTE;
}

interface BroadcastPalette {
  obsidian: string;
  obsidianAlt: string;
  glass: string;
  glassBorder: string;
  ink: string;
  dim: string;
  heat: string;
  gold: string;
  brass: string;
  up: string;
  alert: string;
  paper: string;
  paperInk: string;
  paperDim: string;
  paperStamp: string;
  paperRule: string;
}

function broadcastPalette(theme: WechatVideoRenderSpec["theme"]): BroadcastPalette {
  const base = WECHAT_THEMES[theme]?.palette ?? WECHAT_THEMES.amber.palette;
  const obsidianByTheme: Record<WechatVideoRenderSpec["theme"], { bg: string; alt: string; glass: string; border: string; ink: string; dim: string }> = {
    amber: {
      bg: "#0c0907",
      alt: "#17110b",
      glass: "rgba(23, 18, 13, 0.90)",
      border: "rgba(255, 217, 160, 0.18)",
      ink: "#f7f0e2",
      dim: "#b8ad9b",
    },
    ink: {
      bg: "#101215",
      alt: "#1a1d22",
      glass: "rgba(24, 27, 32, 0.90)",
      border: "rgba(226, 232, 240, 0.16)",
      ink: "#f4f6f8",
      dim: "#a7aeb8",
    },
    blue: {
      bg: "#08101c",
      alt: "#101c2f",
      glass: "rgba(14, 24, 40, 0.82)",
      border: "rgba(180, 212, 255, 0.18)",
      ink: "#f0f5fc",
      dim: "#9fb0c7",
    },
  };
  const o = obsidianByTheme[theme] ?? obsidianByTheme.amber;
  return {
    obsidian: o.bg,
    obsidianAlt: o.alt,
    glass: o.glass,
    glassBorder: o.border,
    ink: o.ink,
    dim: o.dim,
    heat: base.heat,
    gold: base.heatHi,
    brass: theme === "amber" ? "#d9a441" : base.brass,
    up: "#38d39f",
    alert: "#ff4d3d",
    paper: "#f4ecdc",
    paperInk: "#2a1f16",
    paperDim: "#62513f",
    paperStamp: "#a3321c",
    paperRule: "#cfbe9d",
  };
}

// Load repo's brand SVGs once (pure static file read, zero config/DB dependency).
function readBrandSvg(file: string, fallback: string): string {
  try {
    return readFileSync(new URL(`../../../../site/brand/${file}`, import.meta.url), "utf8").trim();
  } catch {
    return fallback;
  }
}

const BRAND_LOGO_SVG = readBrandSvg(
  "logo.svg",
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="116" fill="#15110d"/><circle cx="256" cy="256" r="128" fill="#050403" stroke="#d9a441" stroke-width="54"/><path d="M112 400 L400 112" stroke="#ff8a2a" stroke-width="26" stroke-linecap="round"/></svg>`,
);

const BRAND_LOGO_CLEAN = BRAND_LOGO_SVG.replace(/<!--[\s\S]*?-->/g, "");
function inlineLogoSvg(cls: string, uid: string): string {
  return BRAND_LOGO_CLEAN
    .replace(/id="(ring|disc)"/g, `id="$1-${uid}"`)
    .replace(/url\(#(ring|disc)\)/g, `url(#$1-${uid})`)
    .replace(/<svg\b/, `<svg class="${cls}" aria-label="${escapeHtml(SITE.name)}"`);
}
/**
 * Upgraded live e-acc.ai / email brand wordmark: upright geometric bold `e` + brass gradient `/` + `acc`
 * matching production https://e-acc.ai (.brand-wordmark-text) so cover, hook, masthead & closing lockups align 1:1.
 */
function buildBrandWordmarkHtml(): string {
  const slash = SITE.name.indexOf("/");
  if (slash > 0 && slash < SITE.name.length - 1) {
    const lead = escapeHtml(SITE.name.slice(0, slash));
    const tail = escapeHtml(SITE.name.slice(slash + 1));
    return `<span class="brand-wordmark-text" aria-label="${escapeHtml(SITE.name)}" role="img"><span class="wordmark-lead">${lead}</span><span class="wordmark-slash">/</span><span class="wordmark-tail">${tail}</span></span>`;
  }
  return `<span class="brand-wordmark-text" aria-label="${escapeHtml(SITE.name)}" role="img">${escapeHtml(SITE.name)}</span>`;
}
const BRAND_WORDMARK_INLINE = buildBrandWordmarkHtml();

const BRAND_WORDMARK_CSS = `
.brand-wordmark-text {
  font-family: "Avenir Next", "SF Pro Display", "Inter", "Helvetica Neue", var(--font-sans);
  font-kerning: normal; font-feature-settings: "ss01" 1, "cv01" 1;
  display: inline-flex; align-items: baseline; font-style: normal; font-weight: 600;
  line-height: 1; letter-spacing: -0.035em; transform: translateY(-0.03em); white-space: nowrap;
}
.wordmark-lead { letter-spacing: -0.02em; }
.wordmark-slash {
  display: inline-block; margin-inline: 0.06em; font-size: 1.03em; font-weight: 500;
  transform: translateY(0.015em); color: #d4a24c;
  background: linear-gradient(160deg, #f2d594 8%, #d4a24c 56%, #a67422 100%);
  -webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent;
}
`;

const t = (n: number) => Math.max(0, n).toFixed(3);
const pad2 = (n: number) => String(n).padStart(2, "0");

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

function fitFontSize(text: string, tiers: ReadonlyArray<readonly [maxChars: number, px: number]>, fallbackPx: number): number {
  const len = Array.from(text.trim()).length;
  for (const [max, px] of tiers) {
    if (len <= max) return px;
  }
  return fallbackPx;
}

/** Extracts a concise dramatic metric or number from text when a stat_poster or kpi_metric has no explicit beat.metric. */
function fallbackMetricFromBeat(beat: StoryboardBeat, story?: StoryRefAsset): BeatMetric {
  if (beat.metric) return beat.metric;
  const text = `${beat.headline ?? ""} ${beat.narrationDisplay}`;
  // Prefer high-signal rate/currency/multiplier metrics before generic parameter counts (e.g. 4.39% over 2B).
  const strong = text.match(/([$¥€£]\d[\d.,]*[KMBTkmb亿万]*|\d[\d.,]*(?:%|×|倍|美元|亿美元|万元))/u);
  const generic = text.match(/(\d[\d.,]*(?:GB|TB|亿|万|家|个|K|M|B))/u);
  const val = strong?.[1] ?? generic?.[1] ?? (story?.hotRank ? `#${story.hotRank}` : "AI");
  const rawLabel = beat.subline?.trim() || "";
  const label = rawLabel || (beat.headline && beat.headline.trim() !== beat.kicker?.trim() ? beat.headline.trim() : beat.kicker || story?.section || "核心指标");
  return {
    value: val,
    label,
    sentiment: beat.colorMood === "heat_alert" ? "alert" : "neutral",
  };
}

function fallbackComparisonFromBeat(beat: StoryboardBeat): BeatComparison {
  if (beat.comparison) return beat.comparison;
  const parts = (beat.headline || beat.narrationDisplay).split(/[，,；;→]|而是|却|但/).map((s) => s.trim()).filter(Boolean);
  return {
    beforeLabel: "此前态势",
    beforeText: parts[0] || beat.kicker || "原有模式",
    afterLabel: "最新转折",
    afterText: parts[1] || beat.subline || beat.narrationDisplay.slice(0, 28),
  };
}

function fallbackEntitiesFromBeat(beat: StoryboardBeat, story?: StoryRefAsset): BeatEntity[] {
  if (beat.entities?.length) return beat.entities.slice(0, 4);
  const found = new Set<string>();
  if (story?.sourceName) found.add(story.sourceName);
  for (const m of `${beat.headline ?? ""} ${beat.narrationDisplay}`.matchAll(/\b[A-Z][A-Za-z0-9.-]{1,18}\b/g)) {
    found.add(m[0]);
    if (found.size >= 4) break;
  }
  if (!found.size) found.add(story?.section || "AI SIGNAL");
  return [...found].slice(0, 4).map((name, i) => ({
    name,
    role: i === 0 ? (story?.firstParty ? "FIRST PARTY" : "PRIMARY") : "SIGNAL",
    highlight: i === 0,
  }));
}

function fallbackQuoteFromBeat(beat: StoryboardBeat, story?: StoryRefAsset): BeatQuote {
  if (beat.quote) return beat.quote;
  return {
    text: beat.subline || beat.headline || beat.narrationDisplay,
    attribution: story?.sourceName || SITE.name,
    role: story?.section || beat.kicker,
  };
}

/** Animated SVG sparkline/bars for kpi_metric and stat_poster. */
function renderMetricSvg(series: readonly number[] | undefined, sentiment: BeatMetric["sentiment"]): string {
  const vals = series && series.length >= 2 ? series : sentiment === "alert" ? [84, 76, 68, 42, 18, 6] : [22, 34, 41, 58, 74, 92];
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = Math.max(1e-6, max - min);
  const W = 880;
  const H = 136;
  const padX = 18;
  const padY = 16;
  const pts = vals.map((v, i) => {
    const x = padX + (i / Math.max(1, vals.length - 1)) * (W - padX * 2);
    const y = H - padY - ((v - min) / span) * (H - padY * 2);
    return [x, y] as const;
  });
  const linePath = pts.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const areaPath = `${linePath} L${pts.at(-1)![0].toFixed(1)},${H} L${pts[0]![0].toFixed(1)},${H} Z`;
  const stroke = sentiment === "up" ? "var(--up)" : sentiment === "alert" ? "var(--alert)" : "var(--heat)";
  const barW = Math.min(36, Math.floor((W - padX * 2) / (vals.length * 1.9)));

  return `<svg class="kpi-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <linearGradient id="kpiGrad-${sentiment ?? "n"}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${stroke}" stop-opacity="0.34"/>
        <stop offset="100%" stop-color="${stroke}" stop-opacity="0"/>
      </linearGradient>
    </defs>
    ${[0.25, 0.5, 0.75].map((r) => `<line x1="0" y1="${(H * r).toFixed(1)}" x2="${W}" y2="${(H * r).toFixed(1)}" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>`).join("")}
    ${pts.map(([x, y]) => `<rect class="chart-bar" x="${(x - barW / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barW}" height="${(H - y).toFixed(1)}" rx="6" fill="${stroke}" fill-opacity="0.16"/>`).join("")}
    <path class="chart-area" d="${areaPath}" fill="url(#kpiGrad-${sentiment ?? "n"})"/>
    <path class="chart-line" d="${linePath}" fill="none" stroke="${stroke}" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round" pathLength="100"/>
    ${pts.map(([x, y], i) => `<circle class="chart-dot" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${i === pts.length - 1 ? 8 : 5}" fill="${i === pts.length - 1 ? "var(--gold)" : stroke}" stroke="var(--obsidian)" stroke-width="2.5"/>`).join("")}
  </svg>`;
}

/**
 * Zero-Image Resilience: renders 1 of 4 high-craft procedural editorial graphics so NO card EVER
 * falls back to an empty flat category rectangle.
 */
function renderZeroImageGraphic(
  kind: FallbackGraphic,
  beat: StoryboardBeat,
  story?: StoryRefAsset,
  compact = false,
): string {
  if (kind === "stat_poster") {
    const m = fallbackMetricFromBeat(beat, story);
    const valSize = fitFontSize(m.value, [[4, compact ? 136 : 168], [7, compact ? 110 : 138], [11, compact ? 88 : 108]], compact ? 74 : 88);
    const bars = [38, 62, 48, 86, 70, 96, 58];
    return `<div class="proc-card proc-stat ${compact ? "compact" : ""}">
      <svg class="radar-svg" viewBox="0 0 420 420" aria-hidden="true">
        <circle cx="210" cy="210" r="190" fill="none" stroke="var(--brass)" stroke-opacity="0.14" stroke-width="1.5" stroke-dasharray="6 8"/>
        <circle cx="210" cy="210" r="136" fill="none" stroke="var(--heat)" stroke-opacity="0.22" stroke-width="2"/>
        <circle cx="210" cy="210" r="82" fill="none" stroke="var(--gold)" stroke-opacity="0.12" stroke-width="1"/>
        <line x1="20" y1="210" x2="400" y2="210" stroke="var(--brass)" stroke-opacity="0.12" stroke-width="1"/>
        <line x1="210" y1="20" x2="210" y2="400" stroke="var(--brass)" stroke-opacity="0.12" stroke-width="1"/>
      </svg>
      <div class="proc-eyebrow">SIGNAL METRIC · ${escapeHtml(story?.section || beat.kicker)}</div>
      <div class="proc-stat-val num-display" style="font-size:${valSize}px">${escapeHtml(m.value)}${m.unit ? `<span class="proc-stat-unit">${escapeHtml(m.unit)}</span>` : ""}</div>
      <div class="proc-stat-label">${renderWordSafeHtml(m.label, { highlightWords: beat.highlightKeywords })}</div>
      <div class="proc-bars">${bars.map((h) => `<i style="height:${h}%"></i>`).join("")}</div>
    </div>`;
  }

  if (kind === "versus_card") {
    const cmp = fallbackComparisonFromBeat(beat);
    return `<div class="proc-card proc-vs ${compact ? "compact" : ""}">
      <div class="vs-box before">
        <span class="vs-tag">${escapeHtml(cmp.beforeLabel)}</span>
        <div class="vs-copy">${renderWordSafeHtml(cmp.beforeText)}</div>
      </div>
      <div class="vs-bridge" aria-hidden="true">
        <span class="vs-pill">VS</span>
        <svg viewBox="0 0 36 36" width="32" height="32"><path d="M18 6v24m0 0l-9-9m9 9l9-9" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </div>
      <div class="vs-box after">
        <span class="vs-tag hot">${escapeHtml(cmp.afterLabel)}</span>
        <div class="vs-copy">${renderWordSafeHtml(cmp.afterText, { highlightWords: beat.highlightKeywords })}</div>
      </div>
    </div>`;
  }

  if (kind === "entity_badge_matrix") {
    const entities = fallbackEntitiesFromBeat(beat, story);
    return `<div class="proc-card proc-entities ${compact ? "compact" : ""}">
      <div class="proc-eyebrow">ENTITY SIGNAL · VERIFIED</div>
      <div class="entity-grid count-${entities.length}">
        ${entities.map((e) => `<div class="entity-tile ${e.highlight ? "primary" : ""}">
          <span class="entity-role">${escapeHtml(e.role || "ENTITY")}</span>
          <span class="entity-name">${escapeHtml(e.name)}</span>
          <span class="entity-dot"></span>
        </div>`).join("")}
      </div>
      <div class="proc-telemetry">${escapeHtml(story?.sourceName || SITE.name)} · ${story?.firstParty ? "FIRST-PARTY" : "MULTI-SOURCE"} · LIVE BRIEF</div>
    </div>`;
  }

  // quote_frame
  const q = fallbackQuoteFromBeat(beat, story);
  const qSize = fitFontSize(q.text, [[24, compact ? 40 : 48], [44, compact ? 34 : 40]], compact ? 30 : 34);
  return `<div class="proc-card proc-quote ${compact ? "compact" : ""}">
    <div class="quote-mark" aria-hidden="true">“</div>
    <div class="quote-body" style="font-size:${qSize}px">${renderWordSafeHtml(q.text, { highlightWords: beat.highlightKeywords })}</div>
    <div class="quote-attr">
      <span class="quote-rule"></span>
      <b>${escapeHtml(q.attribution)}</b>${q.role ? `<span class="quote-role">· ${escapeHtml(q.role)}</span>` : ""}
    </div>
  </div>`;
}

/** Renders the uncropped browser/paper mockup for source screenshots, tables, and benchmarks. */
function renderSourceEvidenceMockup(
  beat: StoryboardBeat,
  asset: ResolvedVisualAsset | null | undefined,
  story?: StoryRefAsset,
  compact = false,
): string {
  const ev = beat.sourceEvidence;
  const domain = ev?.domain || (story?.sourceUrl ? (() => { try { return new URL(story.sourceUrl).hostname.replace(/^www\./, ""); } catch { return story.sourceName; } })() : story?.sourceName || "source");
  const isFirst = ev?.firstParty ?? story?.firstParty ?? false;
  const others = ev?.otherSources ?? story?.otherSources ?? 0;
  const band = ev?.focusBand;

  if (asset?.kind === "image") {
    return `<div class="evidence-window ${compact ? "compact" : ""}">
      <div class="evidence-chrome">
        <span class="win-dots"><i></i><i></i><i></i></span>
        <span class="win-domain">${escapeHtml(domain)}</span>
        <span class="win-badge">${isFirst ? "一手原图" : "原图证据"}${others > 0 ? ` · +${others}家` : ""}</span>
      </div>
      <div class="evidence-viewport">
        <img class="evidence-blur" src="${escapeHtml(asset.src)}" alt="" aria-hidden="true">
        <img class="evidence-img" src="${escapeHtml(asset.src)}" alt="">
        ${band ? `<div class="focus-band" style="top:${Math.max(0, Math.min(85, band.yPct))}%;height:${Math.max(8, Math.min(60, band.hPct))}%"></div>` : `<div class="evidence-scan"></div>`}
      </div>
      ${asset.credit ? `<div class="evidence-credit">图源 · ${escapeHtml(asset.credit)}</div>` : ""}
    </div>`;
  }

  // Zero-image verified dossier fallback inside the browser mockup (avoid repeating beat.headline verbatim)
  const rawExcerpt = ev?.highlightExcerpt?.trim() || beat.subline?.trim() || "";
  const excerpt = rawExcerpt && rawExcerpt !== beat.headline?.trim() ? rawExcerpt : beat.narrationDisplay;
  return `<div class="evidence-window dossier ${compact ? "compact" : ""}">
    <div class="evidence-chrome">
      <span class="win-dots"><i></i><i></i><i></i></span>
      <span class="win-domain">${escapeHtml(domain)}</span>
      <span class="win-badge">${isFirst ? "一手信源" : "信源核验"}${others > 0 ? ` · +${others}家` : ""}</span>
    </div>
    <div class="dossier-body">
      <div class="dossier-kicker">VERIFIED DISPATCH · ${escapeHtml(ev?.sourceName || story?.sourceName || SITE.name)}</div>
      <div class="dossier-excerpt">${renderWordSafeHtml(excerpt, { highlightWords: beat.highlightKeywords })}</div>
      <div class="dossier-lines" aria-hidden="true"><span></span><span></span><span class="short"></span></div>
    </div>
  </div>`;
}

/** Renders the primary visual block inside a hero_visual or rapid_card beat. */
function renderMediaOrProcedural(
  beat: StoryboardBeat,
  asset: ResolvedVisualAsset | null | undefined,
  story: StoryRefAsset | undefined,
  compact: boolean,
): string {
  // Video B-roll lives on Track 0 directly under #root (HyperFrames flat-track rule); show crisp viewport frame overlay here.
  if (asset?.kind === "video") {
    return `<div class="broll-aperture ${compact ? "compact" : ""}">
      <span class="corner tl"></span><span class="corner tr"></span><span class="corner bl"></span><span class="corner br"></span>
      <div class="aperture-pill"><i></i>LIVE VISUAL · ${escapeHtml(story?.section || beat.kicker)}</div>
      ${beat.subline ? `<div class="aperture-caption">${renderWordSafeHtml(beat.subline, { highlightWords: beat.highlightKeywords })}</div>` : ""}
    </div>`;
  }
  if (asset?.kind === "image") {
    // Automatically protect tables, benchmarks, and screenshots from object-fit: cover cropping!
    if (asset.isDocumentOrChart) return renderSourceEvidenceMockup(beat, asset, story, compact);
    return `<div class="art-frame ${compact ? "compact" : ""}">
      <img class="art-img" src="${escapeHtml(asset.src)}" alt="">
      <div class="art-sheen"></div>
      ${asset.credit ? `<span class="art-credit">${escapeHtml(asset.credit)}</span>` : ""}
    </div>`;
  }
  return renderZeroImageGraphic(beat.visualIntent.fallbackGraphic || "stat_poster", beat, story, compact);
}

/** Renders the persistent context header for lead / co-lead beats (e.g. 今日头条 · 01/04). */
function renderBeatHeader(beat: StoryboardBeat, story: StoryRefAsset | undefined, progressLabel?: string): string {
  const sourceBits = [
    story?.sourceName || beat.sourceEvidence?.sourceName,
    (story?.firstParty || beat.sourceEvidence?.firstParty) ? "一手" : "",
    (story?.otherSources || beat.sourceEvidence?.otherSources) ? `+${story?.otherSources || beat.sourceEvidence?.otherSources}家` : "",
  ].filter(Boolean).join(" · ");

  return `<div class="beat-head">
    <span class="role-badge">${escapeHtml(beat.roleLabel || beat.kicker || "今日重点")}</span>
    ${progressLabel ? `<span class="step-pill num-display">${escapeHtml(progressLabel)}</span>` : ""}
    <div class="head-meta">
      ${story?.section ? `<span class="cat-chip">${escapeHtml(story.section)}</span>` : ""}
      ${sourceBits ? `<span class="src-tag">${escapeHtml(sourceBits)}</span>` : ""}
    </div>
  </div>`;
}

/** Renders the newsletter-twin 「今日读数」 Chronicle & Intelligence Cost card on the editorial closing scene. */
function renderReadingTelemetryCard(reading: VideoReadingTelemetry): string {
  const ratioStr = reading.costRatio !== null
    ? (reading.costRatio >= 10 ? reading.costRatio.toFixed(0) : reading.costRatio.toFixed(1))
    : null;
  const pct = Math.max(6, Math.min(94, Math.round(reading.epochProgress * 100)));
  const pillAlign = pct >= 82 ? "transform:translateX(-92%)" : pct <= 16 ? "transform:translateX(-8%)" : "transform:translateX(-50%)";
  const costDesc = ratioStr
    ? `${reading.costReference || "前沿"}级智能便宜 ${ratioStr} 倍${reading.halvingMonths ? ` · 每 ${reading.halvingMonths.toFixed(1)} 个月减半` : ""}`
    : "";
  return `<div class="reading-card">
    <div class="reading-head">
      <span class="reading-kicker">今日读数 · ${escapeHtml(reading.epochLabel)}</span>
      ${reading.kardashev !== null ? `<span class="reading-k">K = ${reading.kardashev.toFixed(3)}</span>` : ""}
    </div>
    ${ratioStr ? `<div class="reading-metric-row">
      <span class="reading-ratio num-display">${escapeHtml(ratioStr)}×</span>
      <span class="reading-cost-line">${escapeHtml(costDesc)}</span>
    </div>` : ""}
    <div class="reading-axis-wrap">
      <div class="reading-now-row"><span class="reading-now-pill" style="left:${pct}%;${pillAlign}">现在</span></div>
      <div class="reading-axis-track">
        <div class="reading-axis-fill" style="width:${pct}%"></div>
        <div class="reading-axis-needle" style="left:${pct}%"></div>
      </div>
      <div class="reading-axis-labels"><span>大爆炸</span><span>${escapeHtml(reading.epochLabel)}</span><span>预测 · 对数时间</span></div>
    </div>
    <div class="reading-tagline">${escapeHtml(reading.tagline)}</div>
  </div>`;
}

/** Renders the inner HTML of one visual beat inside Track 3. */
function renderBeatMarkup(
  beat: StoryboardBeat,
  beatIndex: number,
  spec: WechatVideoRenderSpec,
  asset: ResolvedVisualAsset | null | undefined,
  story: StoryRefAsset | undefined,
  meta: {
    leadStep?: string;
    rapidIndex?: number;
    rapidTotal?: number;
    hasBgMedia?: boolean;
    visualStyle: VideoVisualStyle;
    plateSrc?: string | null;
  },
): string {
  const isEditorial = meta.visualStyle === "editorial_plate";
  const rapidCount = spec.beats.filter((b) => b.type === "rapid_card").length;
  const hasEgg = spec.beats.some((b) => b.type === "egg_punchline");

  switch (beat.type) {
    case "cold_open_hook": {
      const headline = beat.headline || spec.cover.hookHeadline;
      const [, mm, dd] = spec.date.split("-");
      const teaser = [
        spec.archetype === "thematic_clash" ? "双焦点对撞" : "深度头条拆解",
        rapidCount ? `${rapidCount} 条高能快讯` : "",
        hasEgg ? "文末彩蛋" : "",
      ].filter(Boolean).join(" · ");

      if (isEditorial) {
        const size = fitFontSize(headline, [[14, 86], [22, 74], [30, 64]], 56);
        const plateImg = asset?.kind === "video" ? null : (meta.plateSrc || (asset?.kind === "image" ? asset.src : null));
        return `<div class="stage action-stage ed-hook-stage">
          <div class="ed-plate-window${asset?.kind === "video" ? " video-cutout" : ""}">
            ${plateImg ? `<img class="ed-plate-img" src="${escapeHtml(plateImg)}" alt="">` : (asset?.kind === "video" ? "" : `<div class="ed-plate-fallback">
              <div class="ed-plate-fallback-date num-display">${escapeHtml(mm ?? "01")}.${escapeHtml(dd ?? "01")}</div>
              <div class="ed-plate-fallback-sub">${escapeHtml(spec.plate?.title || "DAILY OBSERVATORY PLATE")}</div>
            </div>`)}
            <div class="ed-plate-brand-scrim"></div>
            <div class="ed-plate-brand">
              ${inlineLogoSvg("ed-plate-logo", "hook-plate")}
              ${BRAND_WORDMARK_INLINE}
            </div>
            <span class="ed-plate-pill">${escapeHtml(beat.kicker || "今日头条")}</span>
          </div>
          <div class="ed-kicker-line">${escapeHtml(editorialIssueKicker(spec.date, spec.issueNumber))}</div>
          <h1 class="ed-hook-title" style="font-size:${size}px">${renderWordSafeHtml(headline, { highlightWords: beat.highlightKeywords })}</h1>
          ${beat.subline ? `<p class="ed-hook-sub">${renderWordSafeHtml(beat.subline, { highlightWords: beat.highlightKeywords })}</p>` : ""}
          <div class="ed-hook-teaser"><span>${escapeHtml(teaser)}</span><span class="ed-hook-arrow">${escapeHtml(spec.site)} →</span></div>
        </div>`;
      }

      const size = fitFontSize(headline, [[14, 98], [22, 86], [30, 74]], 64);
      const archBars = [28, 52, 38, 76, 62, 92, 50, 70, 42, 84, 58];
      return `<div class="stage hook-stage${meta.hasBgMedia ? "" : " no-media"}">
        <div class="hook-eyebrow"><span class="live-dot"></span>${escapeHtml(beat.kicker || "BREAKING · 今日头条")}</div>
        <h1 class="hook-title" style="font-size:${size}px">${renderWordSafeHtml(headline, { highlightWords: beat.highlightKeywords })}</h1>
        ${beat.subline ? `<p class="hook-sub">${renderWordSafeHtml(beat.subline, { highlightWords: beat.highlightKeywords })}</p>` : ""}
        <div class="hook-rule"></div>
        <div class="hook-teaser">${escapeHtml(teaser)}</div>
        ${meta.hasBgMedia ? "" : `<div class="hook-arch-card" aria-hidden="true">
          <div class="hook-arch-date num-display">${escapeHtml(mm ?? "01")}.${escapeHtml(dd ?? "01")}</div>
          <svg class="hook-arch-rings" viewBox="0 0 360 360">
            <circle cx="180" cy="180" r="154" fill="none" stroke="var(--brass)" stroke-width="1.5" stroke-dasharray="7 9" stroke-opacity="0.38"/>
            <circle cx="180" cy="180" r="106" fill="none" stroke="var(--heat)" stroke-width="3" stroke-opacity="0.65"/>
            <circle cx="180" cy="180" r="56" fill="#070504" stroke="var(--gold)" stroke-width="1.5" stroke-opacity="0.35"/>
            <line x1="48" y1="312" x2="312" y2="48" stroke="var(--heat)" stroke-width="7" stroke-linecap="round" stroke-opacity="0.78"/>
          </svg>
          <div class="hook-arch-foot">
            <div class="hook-arch-bars">${archBars.map((h) => `<i style="height:${h}%"></i>`).join("")}</div>
            <span class="hook-arch-meta">VOL.${spec.issueNumber} · ${escapeHtml(spec.site.toUpperCase())}</span>
          </div>
        </div>`}
      </div>`;
    }

    case "hero_visual": {
      const headline = beat.headline || story?.title || beat.kicker;
      const size = fitFontSize(headline, [[20, 62], [32, 54]], 46);
      return `<div class="stage action-stage">
        ${renderBeatHeader(beat, story, meta.leadStep)}
        <h2 class="beat-title" style="font-size:${size}px">${renderWordSafeHtml(headline, { highlightWords: beat.highlightKeywords })}</h2>
        <div class="stage-visual">${renderMediaOrProcedural(beat, asset, story, false)}</div>
      </div>`;
    }

    case "kpi_metric": {
      const m = fallbackMetricFromBeat(beat, story);
      const valSize = fitFontSize(m.value, [[4, 212], [7, 174], [10, 140]], 112);
      const sentiment = m.sentiment ?? "neutral";
      const isNumeric = /^[$¥€£+-]?\d/.test(m.value.trim());
      return `<div class="stage action-stage kpi-stage">
        ${renderBeatHeader(beat, story, meta.leadStep)}
        ${beat.headline ? `<h2 class="beat-title compact">${renderWordSafeHtml(beat.headline, { highlightWords: beat.highlightKeywords })}</h2>` : ""}
        <div class="kpi-panel mood-${sentiment}">
          <div class="kpi-top-row">
            <span class="kpi-kicker">${escapeHtml(beat.kicker || "KEY METRIC")}</span>
            ${m.delta ? `<span class="delta-pill ${sentiment}">${escapeHtml(m.delta)}</span>` : ""}
          </div>
          <div class="kpi-hero-row">
            <span class="kpi-value num-display" style="font-size:${valSize}px"${isNumeric ? ` data-count-raw="${escapeHtml(m.value)}"` : ""}>${escapeHtml(m.value)}</span>
            ${m.unit ? `<span class="kpi-unit">${escapeHtml(m.unit)}</span>` : ""}
          </div>
          <div class="kpi-label">${renderWordSafeHtml(
            m.label.trim() === (beat.kicker ?? "").trim() && beat.narrationDisplay
              ? beat.narrationDisplay
              : m.label,
            { highlightWords: beat.highlightKeywords },
          )}</div>
          ${renderMetricSvg(m.series, sentiment)}
          ${beat.subline ? `<div class="kpi-note">${renderWordSafeHtml(beat.subline, { highlightWords: beat.highlightKeywords })}</div>` : ""}
        </div>
      </div>`;
    }

    case "comparison_split": {
      const cmp = fallbackComparisonFromBeat(beat);
      return `<div class="stage action-stage cmp-stage">
        ${renderBeatHeader(beat, story, meta.leadStep)}
        ${beat.headline ? `<h2 class="beat-title compact">${renderWordSafeHtml(beat.headline, { highlightWords: beat.highlightKeywords })}</h2>` : ""}
        <div class="cmp-stack">
          <div class="cmp-card cmp-before">
            <div class="cmp-tag">${escapeHtml(cmp.beforeLabel)}</div>
            <div class="cmp-text">${renderWordSafeHtml(cmp.beforeText)}</div>
          </div>
          <div class="cmp-arrow" aria-hidden="true">
            <svg viewBox="0 0 48 48" width="44" height="44">
              <circle cx="24" cy="24" r="22" fill="rgba(255,106,26,0.16)" stroke="var(--heat)" stroke-width="2"/>
              <path d="M24 14v20m0 0l-8-8m8 8l8-8" fill="none" stroke="var(--gold)" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </div>
          <div class="cmp-card cmp-after">
            <div class="cmp-tag hot">${escapeHtml(cmp.afterLabel)}</div>
            <div class="cmp-text">${renderWordSafeHtml(cmp.afterText, { highlightWords: beat.highlightKeywords })}</div>
            ${cmp.verdict ? `<div class="cmp-verdict">${escapeHtml(cmp.verdict)}</div>` : ""}
          </div>
        </div>
      </div>`;
    }

    case "source_evidence": {
      const headline = beat.headline || story?.title || beat.kicker;
      return `<div class="stage action-stage">
        ${renderBeatHeader(beat, story, meta.leadStep)}
        <h2 class="beat-title compact">${renderWordSafeHtml(headline, { highlightWords: beat.highlightKeywords })}</h2>
        <div class="stage-visual">${renderSourceEvidenceMockup(beat, asset, story, false)}</div>
      </div>`;
    }

    case "editorial_insight": {
      const q = fallbackQuoteFromBeat(beat, story);
      const size = fitFontSize(q.text, [[24, 58], [40, 50], [60, 44]], 38);
      return `<div class="stage action-stage insight-stage">
        ${renderBeatHeader(beat, story, meta.leadStep)}
        <div class="insight-slab">
          <div class="insight-kicker"><span class="rule"></span>${escapeHtml(SITE.name)} 洞察 · ${escapeHtml(beat.kicker || "WHY IT MATTERS")}</div>
          <div class="insight-quote-mark" aria-hidden="true">“</div>
          <blockquote class="insight-copy" style="font-size:${size}px">${renderWordSafeHtml(q.text, { highlightWords: beat.highlightKeywords })}</blockquote>
          <div class="insight-foot">
            <span class="insight-attr">${escapeHtml(q.attribution)}</span>
            ${q.role ? `<span class="insight-role">· ${escapeHtml(q.role)}</span>` : ""}
          </div>
        </div>
      </div>`;
    }

    case "whats_next": {
      const items = (beat.bullets?.length ? beat.bullets : [beat.subline || beat.narrationDisplay]).slice(0, 3);
      return `<div class="stage action-stage next-stage">
        ${renderBeatHeader(beat, story, meta.leadStep)}
        ${beat.headline ? `<h2 class="beat-title compact">${renderWordSafeHtml(beat.headline, { highlightWords: beat.highlightKeywords })}</h2>` : ""}
        <ol class="next-list">
          ${items.map((item, idx) => `<li class="next-item">
            <span class="next-num num-display">${pad2(idx + 1)}</span>
            <span class="next-text">${renderWordSafeHtml(item, { highlightWords: beat.highlightKeywords })}</span>
          </li>`).join("")}
        </ol>
      </div>`;
    }

    case "rapid_card": {
      const rIdx = meta.rapidIndex ?? 0;
      const rTotal = Math.max(1, meta.rapidTotal ?? 1);
      const headline = beat.headline || story?.title || beat.kicker;
      const hSize = fitFontSize(headline, [[18, 58], [28, 50]], 44);
      const upperIsStatPoster = !asset && (beat.visualIntent.fallbackGraphic || "stat_poster") === "stat_poster";
      const subline = beat.subline?.trim() ?? "";
      const metricLabel = beat.metric?.label?.trim() ?? "";
      const punchTag = upperIsStatPoster
        ? (subline && subline !== metricLabel ? subline : "")
        : beat.metric
          ? `${beat.metric.value}${beat.metric.unit ?? ""} · ${beat.metric.label}`
          : subline;
      return `<div class="stage action-stage rapid-stage">
        <div class="rapid-bar">
          <span class="role-badge">快讯</span>
          <span class="rapid-counter num-display">${pad2(rIdx + 1)}<em>/${pad2(rTotal)}</em></span>
          <div class="rapid-dots">${Array.from({ length: rTotal }, (_, j) => `<i class="${j < rIdx ? "done" : j === rIdx ? "active" : ""}"></i>`).join("")}</div>
        </div>
        <div class="rapid-card-shell">
          <div class="rapid-visual">${renderMediaOrProcedural(beat, asset, story, true)}</div>
          <div class="rapid-body">
            <div class="rapid-watermark num-display" aria-hidden="true">${pad2(rIdx + 1)}</div>
            <div class="rapid-meta">
              ${story?.section ? `<span class="cat-chip">${escapeHtml(story.section)}</span>` : ""}
              <span class="src-tag">${escapeHtml(story?.sourceName || beat.kicker)}</span>
            </div>
            <h2 class="rapid-title" style="font-size:${hSize}px">${renderWordSafeHtml(headline, { highlightWords: beat.highlightKeywords }).replace(/(?:<span class="tk hl">[^<]+<\/span>){2,}/g, (grp) => {
              const plain = grp.replace(/<[^>]+>/g, "");
              return Array.from(plain).length <= 4 ? `<span class="tk-grp">${grp}</span>` : grp;
            })}</h2>
            ${punchTag ? `<div class="rapid-punch"><span class="punch-bar"></span><span class="punch-text">${renderWordSafeHtml(punchTag, { highlightWords: beat.highlightKeywords })}</span></div>` : ""}
          </div>
        </div>
      </div>`;
    }

    case "egg_punchline": {
      const headline = beat.headline || story?.title || beat.kicker;
      const hSize = fitFontSize(headline, [[18, 60], [30, 52]], 44);
      const rawEggSubtag = beat.kicker?.trim() ?? "";
      const eggSubtag = !rawEggSubtag || rawEggSubtag === "今日彩蛋" || rawEggSubtag === "彩蛋" ? "今日 AI 迷惑行为" : rawEggSubtag;
      return `<div class="stage action-stage egg-stage">
        <div class="egg-header">
          <span class="egg-stamp">今日彩蛋</span>
          <span class="egg-subtag">${escapeHtml(eggSubtag)}</span>
        </div>
        <h2 class="egg-title" style="font-size:${hSize}px">${renderWordSafeHtml(headline, { highlightWords: beat.highlightKeywords })}</h2>
        <div class="egg-src">${escapeHtml(story?.sourceName || "今日奇闻")}</div>
        <div class="egg-frame">
          ${asset?.kind === "image"
            ? `<div class="polaroid"><img src="${escapeHtml(asset.src)}" alt="">${beat.subline ? `<div class="polaroid-cap">${escapeHtml(beat.subline)}</div>` : ""}</div>`
            : `<div class="polaroid text-only">
                <div class="polaroid-kicker"><span>“</span>REALITY CHECK · 今日反差</div>
                <div class="polaroid-quote">${renderWordSafeHtml(beat.subline || beat.narrationDisplay, { highlightWords: beat.highlightKeywords })}</div>
                <div class="polaroid-foot">
                  <span class="polaroid-rule"></span>
                  <span class="polaroid-cap">E/ACC · DAILY ODDITY</span>
                </div>
              </div>`}
        </div>
      </div>`;
    }

    case "closing_cta": {
      const question = beat.cta?.question || spec.publishing.debateQuestion || "你最关注今天哪一条？评论区聊聊";
      const opts = beat.cta?.options;
      const siteLabel = beat.cta?.siteLabel || spec.site;
      const footerNote = beat.cta?.footerNote || `${WECHAT_COLUMN} · 每天 ${EDITION_TIMES.daily} 更新`;
      if (isEditorial) {
        const hasReading = !!spec.reading;
        const qSize = fitFontSize(question, hasReading ? [[20, 48], [32, 42]] : [[22, 54], [36, 46]], hasReading ? 38 : 42);
        const rawNote = beat.cta?.footerNote?.trim() ?? "";
        const bridgeCadence = !rawNote || /完整早报|壁纸|邮件订阅/.test(rawNote)
          ? `每日 ${EDITION_TIMES.daily} 同步 · 邮件 / 公众号 / 网页版`
          : rawNote;
        return `<div class="stage action-stage cta-stage ed-cta-stage${hasReading ? " with-reading" : ""}">
          <div class="cta-debate-card">
            <div class="cta-pill"><span>●</span>今日一问 · 评论区聊聊</div>
            <h2 class="cta-question" style="font-size:${qSize}px">${renderWordSafeHtml(question, { highlightWords: beat.highlightKeywords })}</h2>
            ${opts?.length === 2 ? `<div class="cta-options">
              <span class="cta-opt opt-a"><b>A</b>${escapeHtml(opts[0])}</span>
              <span class="cta-opt opt-b"><b>B</b>${escapeHtml(opts[1])}</span>
            </div>` : ""}
          </div>
          ${spec.reading ? renderReadingTelemetryCard(spec.reading) : ""}
          <div class="cta-brand-lockup ed-brand-bridge">
            <div class="cta-logo-wrap">
              ${inlineLogoSvg("cta-logo", "cta")}
              <div class="cta-wordmark">${BRAND_WORDMARK_INLINE}</div>
            </div>
            <div class="ed-bridge-copy">
              <div class="cta-link-bar">完整早报 &amp; 同款每日 4K 壁纸 → <b>${escapeHtml(siteLabel)} 邮件订阅</b></div>
              <div class="cta-cadence">${escapeHtml(bridgeCadence)}</div>
            </div>
          </div>
        </div>`;
      }
      const qSize = fitFontSize(question, [[22, 56], [36, 48]], 42);
      return `<div class="stage action-stage cta-stage">
        <div class="cta-debate-card">
          <div class="cta-pill"><span>●</span>今日一问 · 评论区聊聊</div>
          <h2 class="cta-question" style="font-size:${qSize}px">${renderWordSafeHtml(question, { highlightWords: beat.highlightKeywords })}</h2>
          ${opts?.length === 2 ? `<div class="cta-options">
            <span class="cta-opt opt-a"><b>A</b>${escapeHtml(opts[0])}</span>
            <span class="cta-opt opt-b"><b>B</b>${escapeHtml(opts[1])}</span>
          </div>` : ""}
        </div>
        <div class="cta-brand-lockup">
          <div class="cta-logo-wrap">
            ${inlineLogoSvg("cta-logo", "cta")}
            <div class="cta-wordmark">${BRAND_WORDMARK_INLINE}</div>
          </div>
          <div class="cta-link-bar">完整早报与原文出处 → <b>${escapeHtml(siteLabel)}</b></div>
          <div class="cta-cadence">${escapeHtml(footerNote)}</div>
        </div>
      </div>`;
    }
  }
  // Unreachable exhaustiveness fallback
  return `<div class="stage action-stage" data-beat-fallback="${beatIndex}"></div>`;
}

interface EpisodeChapter {
  key: string;
  index: number;
  total: number;
  label: string;
  start: number;
  end: number;
}

const CHAPTER_LABELS: Record<StoryboardBeat["section"], string> = {
  hook: "开场",
  lead: "头条",
  co_lead: "对撞",
  rapid: "快讯",
  egg: "彩蛋",
  closing: "结语",
};

/** Groups consecutive beats into labeled chapters for the segmented broadcast scrubber (one segment per story/beat). */
function buildChapters(beats: readonly StoryboardBeat[], timing: VideoCutTiming): EpisodeChapter[] {
  const byId = new Map(timing.beats.map((b) => [b.beatId, b]));
  const raw: Array<{ key: string; section: StoryboardBeat["section"]; start: number; end: number }> = [];
  for (const beat of beats) {
    const bt = byId.get(beat.id);
    if (!bt) continue;
    const key = beat.type === "rapid_card" ? `rapid:${beat.id}` : beat.section;
    const last = raw.at(-1);
    if (last && last.key === key && !key.startsWith("rapid:")) {
      last.end = bt.end;
    } else {
      raw.push({ key, section: beat.section, start: bt.start, end: bt.end });
    }
  }
  const rapidCount = raw.filter((c) => c.section === "rapid").length;
  let rapidSeen = 0;
  return raw.map((ch, idx) => {
    let label = CHAPTER_LABELS[ch.section] ?? "速览";
    if (ch.section === "rapid") {
      rapidSeen++;
      if (rapidCount > 1) label = `快讯 ${pad2(rapidSeen)}`;
    }
    return {
      key: ch.key,
      index: idx,
      total: raw.length,
      label,
      start: ch.start,
      end: ch.end,
    };
  });
}

/** Realistic WeChat Channels UI overlay guide shown only in Admin Preview mode (toggleable). */
function renderSafeZonePreviewOverlay(visible: boolean): string {
  return `<div id="wx-safe-overlay" class="${visible ? "visible" : ""}" aria-hidden="true">
    <div class="wx-top-bar">
      <div class="wx-status"><span>${escapeHtml(EDITION_TIMES.daily)}</span><span class="wx-island"></span><span>5G 100%</span></div>
      <div class="wx-nav"><span>‹</span><span class="wx-tabs"><i>关注</i><i>朋友</i><i class="on">推荐</i></span><span>⌕</span></div>
      <div class="wx-guide-label">TOP UNSAFE · y = 0..${SAFE_ZONES.top}px</div>
    </div>
    <div class="wx-right-rail">
      <div class="wx-rail-tag">RIGHT RAIL<br>176px</div>
      <div class="wx-btn avatar"><span>e/acc</span><b>+</b></div>
      <div class="wx-btn"><i>♥</i><span>1.2万</span></div>
      <div class="wx-btn"><i>↗</i><span>3680</span></div>
      <div class="wx-btn"><i>★</i><span>5120</span></div>
      <div class="wx-btn"><i>💬</i><span>428</span></div>
    </div>
    <div class="wx-bottom-bar">
      <div class="wx-guide-label">BOTTOM UNSAFE · y = ${VIDEO_SIZE.height - SAFE_ZONES.bottom}..${VIDEO_SIZE.height}px</div>
      <div class="wx-anchor">🔗 完整早报 · e-acc.ai</div>
      <div class="wx-author">@${escapeHtml(SITE.name)}</div>
      <div class="wx-desc">AI 早报｜今日头条深度拆解 + 高能快讯 #AI早报 #人工智能</div>
      <div class="wx-scrubber"><i></i></div>
    </div>
  </div>`;
}

/**
 * Pure GSAP-compatible micro-timeline fallback ONLY used in Admin Browser Preview if `gsap.min.js`
 * is not provided or unavailable offline. Never runs when real GSAP is loaded.
 */
const PREVIEW_GSAP_SHIM = `
if (typeof window.gsap === "undefined") {
  window.gsap = (() => {
    const parseColor = (c) => {
      if (!c || typeof c !== "string") return null;
      const hex = c.trim().match(/^#([0-9a-f]{6})$/i);
      if (hex) { const n = parseInt(hex[1], 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
      return null;
    };
    const lerp = (a, b, p) => a + (b - a) * p;
    const easeOut = (p) => 1 - Math.pow(1 - p, 3);
    const resolveEls = (target) => {
      if (!target) return [];
      if (typeof target === "string") return Array.from(document.querySelectorAll(target));
      if (target instanceof Element) return [target];
      if (Array.isArray(target) || target instanceof NodeList) return Array.from(target);
      return [target];
    };
    const applyState = (el, st) => {
      if (!(el instanceof HTMLElement || el instanceof SVGElement)) return;
      if (st.opacity !== undefined) el.style.opacity = String(st.opacity);
      if (st.color !== undefined) el.style.color = st.color;
      if (st.backgroundColor !== undefined) el.style.backgroundColor = st.backgroundColor;
      if (st.borderColor !== undefined) el.style.borderColor = st.borderColor;
      if (st.borderBottomColor !== undefined) el.style.borderBottomColor = st.borderBottomColor;
      if (st.textShadow !== undefined) el.style.textShadow = st.textShadow;
      if (st.strokeDashoffset !== undefined) el.style.strokeDashoffset = String(st.strokeDashoffset);
      const tParts = [];
      if (st.x !== undefined || st.y !== undefined) tParts.push("translate(" + (st.x || 0) + "px," + (st.y || 0) + "px)");
      if (st.scale !== undefined) tParts.push("scale(" + st.scale + ")");
      if (st.scaleX !== undefined) tParts.push("scaleX(" + st.scaleX + ")");
      if (st.scaleY !== undefined) tParts.push("scaleY(" + st.scaleY + ")");
      if (st.rotation !== undefined) tParts.push("rotate(" + st.rotation + "deg)");
      if (tParts.length) el.style.transform = tParts.join(" ");
    };
    return {
      timeline() {
        const tweens = [];
        let curTime = 0;
        let maxTime = 0;
        let playing = false;
        let rate = 1;
        let rafId = 0;
        let lastTs = 0;
        const api = {
          fromTo(target, fromVars, toVars, at = 0) {
            const els = resolveEls(target);
            const dur = Number(toVars.duration || 0.001);
            const stagger = Number(toVars.stagger || 0);
            els.forEach((el, idx) => {
              const start = Number(at) + idx * stagger;
              tweens.push({ el, from: fromVars, to: toVars, start, dur });
              maxTime = Math.max(maxTime, start + dur);
            });
            return api;
          },
          to(target, toVars, at = 0) {
            const els = resolveEls(target);
            const dur = Number(toVars.duration || 0.001);
            const stagger = Number(toVars.stagger || 0);
            els.forEach((el, idx) => {
              const start = Number(at) + idx * stagger;
              tweens.push({ el, from: null, to: toVars, start, dur });
              maxTime = Math.max(maxTime, start + dur);
            });
            return api;
          },
          set(target, vars, at = 0) {
            return api.to(target, { ...vars, duration: 0.001 }, at);
          },
          duration() { return maxTime; },
          time(v) { if (v === undefined) return curTime; api.seek(v); return api; },
          timeScale(r) { if (r === undefined) return rate; rate = r; return api; },
          paused() { return !playing; },
          seek(sec) {
            curTime = Math.max(0, Math.min(sec, maxTime || sec));
            const states = new Map();
            for (const tw of tweens) {
              const st = states.get(tw.el) || {};
              if (curTime < tw.start) {
                if (tw.from && tw.to.immediateRender !== false) {
                  for (const [k, v] of Object.entries(tw.from)) {
                    if (k !== "duration" && k !== "ease" && k !== "stagger" && k !== "transformOrigin" && k !== "onUpdate") {
                      if (st[k] === undefined) st[k] = v;
                    }
                  }
                }
                states.set(tw.el, st);
                continue;
              }
              const rawP = tw.dur <= 0 ? 1 : Math.min(1, (curTime - tw.start) / tw.dur);
              const p = tw.to.ease === "none" ? rawP : easeOut(rawP);
              for (const [k, v] of Object.entries(tw.to)) {
                if (["duration","ease","stagger","transformOrigin","yoyo","repeat","immediateRender","onUpdate"].includes(k)) continue;
                const fv = tw.from && tw.from[k] !== undefined ? tw.from[k] : st[k];
                if (typeof v === "number" && typeof fv === "number") st[k] = lerp(fv, v, p);
                else if (typeof v === "string" && typeof fv === "string") {
                  const ca = parseColor(fv); const cb = parseColor(v);
                  st[k] = ca && cb ? "rgb(" + Math.round(lerp(ca[0], cb[0], p)) + "," + Math.round(lerp(ca[1], cb[1], p)) + "," + Math.round(lerp(ca[2], cb[2], p)) + ")" : (p >= 0.5 ? v : fv);
                } else st[k] = v;
              }
              if (typeof tw.to.onUpdate === "function" && tw.el && typeof tw.el === "object" && "v" in tw.el) {
                tw.el.v = lerp(tw.from?.v ?? 0, tw.to.v ?? 0, p);
                tw.to.onUpdate();
              }
              states.set(tw.el, st);
            }
            for (const [el, st] of states) applyState(el, st);
            // Toggle clip visibility in preview mode cleanly by data-start/data-duration
            document.querySelectorAll(".clip[data-start]").forEach((el) => {
              const s = Number(el.getAttribute("data-start") || 0);
              const d = Number(el.getAttribute("data-duration") || 0);
              const isSub = el.classList.contains("sub");
              const vis = curTime >= s && (isSub ? curTime < s + d : curTime < s + d + 0.02);
              el.style.visibility = vis ? "visible" : "hidden";
              if (el.tagName === "VIDEO") {
                try {
                  if (vis && Math.abs(el.currentTime - (curTime - s)) > 0.15) el.currentTime = Math.max(0, curTime - s);
                } catch {}
              }
            });
            return api;
          },
          play() {
            if (playing) return api;
            playing = true;
            lastTs = performance.now();
            const tick = (now) => {
              if (!playing) return;
              const dt = ((now - lastTs) / 1000) * rate;
              lastTs = now;
              if (curTime + dt >= maxTime) { api.seek(0); } else { api.seek(curTime + dt); }
              rafId = requestAnimationFrame(tick);
            };
            rafId = requestAnimationFrame(tick);
            return api;
          },
          pause() { playing = false; cancelAnimationFrame(rafId); return api; },
        };
        return api;
      },
    };
  })();
}
`;

/**
 * Generates the complete standalone HTML5 + CSS + SVG + flat Track-0 <video> + GSAP composition
 * for HyperFrames rendering (`mode: "render"`) OR Admin Workbench interactive browser preview (`mode: "preview"`).
 */
export function renderVideoCompositionHtml(
  spec: WechatVideoRenderSpec,
  timing: VideoCutTiming,
  options: VideoCompositionOptions,
): string {
  if (options.aspect === "16:9") {
    return renderVideoComposition16x9Internal(spec, timing, options);
  }
  const mode = options.mode ?? "render";
  const visualStyle = resolveVisualStyle(spec, options.visualStyle);
  const isEditorial = visualStyle === "editorial_plate";
  const fps = options.fps ?? 30;
  const C = broadcastPalette(spec.theme);
  const E = resolveEditorialPalette(spec);
  const plateSrc = options.plateSrc ?? options.coverAsset?.src ?? spec.plate?.imageUrl ?? null;
  const edSubActive = E.mood === "cool" ? "#bae6fd" : "#ffd6e0";
  const edSubKw = E.mood === "cool" ? "#7dd3fc" : "#ff8fab";
  const edSubKwBg = E.mood === "cool" ? "rgba(125,211,252,0.22)" : "rgba(255,143,171,0.22)";
  const [, month, day] = spec.date.split("-");
  const storiesByKey = new Map(spec.stories.map((s) => [s.key, s]));
  const timingById = new Map(timing.beats.map((b) => [b.beatId, b]));
  const assets = options.assets ?? {};

  // Compute progress badges for lead/co-lead beats and rapid_card beats.
  const leadBeats = spec.beats.filter((b) => b.section === "lead" || b.section === "co_lead");
  const rapidBeats = spec.beats.filter((b) => b.type === "rapid_card");
  const chapters = buildChapters(spec.beats, timing);

  // Track 0: Flat direct-child <video muted> and ambient full-bleed <img> backdrops (HyperFrames compliant!).
  const track0Nodes: string[] = [];
  const beatNodes: string[] = [];
  const beatMetaForScript: Array<{
    id: string;
    idx: number;
    type: StoryboardBeat["type"];
    section: StoryboardBeat["section"];
    start: number;
    end: number;
    audioStart: number;
    audioEnd: number;
    hasTrack0Video: boolean;
    hasTrack0Image: boolean;
  }> = [];

  spec.beats.forEach((beat, idx) => {
    const bt = timingById.get(beat.id);
    if (!bt) return;
    const dur = Math.max(0.1, bt.end - bt.start);
    const story = beat.entryKey ? storiesByKey.get(beat.entryKey) : undefined;
    const asset = assets[beat.id] ?? null;

    let hasTrack0Video = false;
    let hasTrack0Image = false;
    if (asset?.kind === "video") {
      hasTrack0Video = true;
      const vMode = isEditorial && beat.type === "cold_open_hook"
        ? "plate-slot"
        : beat.type === "editorial_insight"
          ? "dimmed"
          : beat.type === "cold_open_hook"
            ? "hero"
            : "ambient";
      track0Nodes.push(
        `<video id="bgv-${idx}" class="clip bg-video ${vMode}" data-start="${t(bt.start)}" data-duration="${t(dur)}" data-track-index="0" src="${escapeHtml(asset.src)}" muted playsinline preload="auto"></video>`,
      );
    } else if (!isEditorial && beat.type === "cold_open_hook") {
      const hookImg = asset?.kind === "image" ? asset.src : options.coverAsset?.src;
      if (hookImg) {
        hasTrack0Image = true;
        track0Nodes.push(
          `<div id="bgi-${idx}" class="clip bg-image hero" data-start="${t(bt.start)}" data-duration="${t(dur)}" data-track-index="0"><img src="${escapeHtml(hookImg)}" alt=""></div>`,
        );
      }
    } else if (!isEditorial && beat.type === "editorial_insight" && asset?.kind === "image") {
      hasTrack0Image = true;
      track0Nodes.push(
        `<div id="bgi-${idx}" class="clip bg-image dimmed" data-start="${t(bt.start)}" data-duration="${t(dur)}" data-track-index="0"><img src="${escapeHtml(asset.src)}" alt=""></div>`,
      );
    }

    const leadPos = leadBeats.findIndex((b) => b.id === beat.id);
    const rapidPos = rapidBeats.findIndex((b) => b.id === beat.id);
    const html = renderBeatMarkup(beat, idx, spec, asset, story, {
      leadStep: leadPos >= 0 && leadBeats.length > 1 ? `${pad2(leadPos + 1)}/${pad2(leadBeats.length)}` : undefined,
      rapidIndex: rapidPos >= 0 ? rapidPos : undefined,
      rapidTotal: rapidBeats.length || undefined,
      hasBgMedia: hasTrack0Video || hasTrack0Image,
      visualStyle,
      plateSrc,
    });

    beatNodes.push(
      `<section id="beat-${idx}" class="clip beat beat-${beat.type} mood-${beat.colorMood}" data-start="${t(bt.start)}" data-duration="${t(dur)}" data-track-index="1">${html}</section>`,
    );

    beatMetaForScript.push({
      id: beat.id,
      idx,
      type: beat.type,
      section: beat.section,
      start: bt.start,
      end: bt.end,
      audioStart: bt.audioStart,
      audioEnd: bt.audioEnd,
      hasTrack0Video,
      hasTrack0Image,
    });
  });

  // Track 4: Broadcast Subtitle clips inside x: 56..904, bottom: 420px.
  const eggBeatIds = new Set(spec.beats.filter((b) => b.type === "egg_punchline").map((b) => b.id));
  const subtitleNodes: string[] = [];
  const subScriptData: Array<{
    start: number;
    end: number;
    words: Array<{ at: number; end: number; hl: boolean }>;
  }> = [];

  timing.subtitles.forEach((clip: SubtitleClip, k: number) => {
    const dur = Math.max(0.2, clip.end - clip.start);
    const onPaper = eggBeatIds.has(clip.beatId);
    const wordHtml = clip.tokens
      .map((tok) => {
        if (/^\s+$/.test(tok.text)) return " ";
        return `<span class="w${tok.highlight ? " kw" : ""}">${escapeHtml(tok.text)}</span>`;
      })
      .join("");
    subtitleNodes.push(
      `<div id="sub-${k}" class="clip sub${onPaper ? " on-paper" : ""}" data-start="${t(clip.start)}" data-duration="${t(dur)}" data-track-index="2"><p class="sub-pill">${wordHtml}</p></div>`,
    );
    subScriptData.push({
      start: clip.start,
      end: clip.end,
      words: clip.tokens
        .filter((tok) => !/^\s+$/.test(tok.text))
        .map((tok) => ({ at: tok.at, end: tok.end ?? tok.at + 0.16, hl: !!tok.highlight })),
    });
  });

  const timelinePayload = {
    duration: timing.duration,
    mode,
    visualStyle,
    chapters,
    beats: beatMetaForScript,
    subtitles: subScriptData,
    palette: isEditorial
      ? {
          chromeNormal: E.ink,
          chromeDateNormal: E.accent,
          chromeVolNormal: E.inkMuted,
          chromeVolBgNormal: E.panelBg,
          chromeVolBorderNormal: E.line,
          progBgNormal: E.line,
          chromeEgg: E.skyInk,
          chromeDateEgg: edSubKw,
          chromeVolEgg: E.skyInk,
          chromeVolBgEgg: "rgba(255,255,255,0.10)",
          chromeVolBorderEgg: "rgba(255,255,255,0.24)",
          progBgEgg: "rgba(255,255,255,0.18)",
          subUpcoming: "#f4ecee",
          subActive: edSubActive,
          subKw: edSubKw,
          subKwBg: edSubKwBg,
          subKwSettled: edSubActive,
        }
      : {
          chromeNormal: C.ink,
          chromeDateNormal: C.gold,
          chromeVolNormal: C.dim,
          chromeVolBgNormal: "rgba(255,255,255,0.08)",
          chromeVolBorderNormal: "rgba(255,217,160,0.18)",
          progBgNormal: "rgba(255,255,255,0.15)",
          chromeEgg: C.paperInk,
          chromeDateEgg: C.paperStamp,
          chromeVolEgg: C.paperDim,
          chromeVolBgEgg: "rgba(42,31,22,0.08)",
          chromeVolBorderEgg: "rgba(42,31,22,0.22)",
          progBgEgg: "rgba(42,31,22,0.16)",
          subUpcoming: "#ede6da",
          subActive: C.gold,
          subKw: C.heat,
          subKwBg: "rgba(255,106,26,0.22)",
          subKwSettled: C.gold,
        },
  };

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=${VIDEO_SIZE.width}, height=${VIDEO_SIZE.height}">
<title>${escapeHtml(WECHAT_COLUMN)} · ${escapeHtml(spec.date)}</title>
${options.gsapSrc ? `<script src="${escapeHtml(options.gsapSrc)}"></script>` : ""}
<style>
${fontFaceCss(options.fonts)}
:root {
  --obsidian: ${C.obsidian};
  --obsidian-alt: ${C.obsidianAlt};
  --glass: ${C.glass};
  --glass-border: ${C.glassBorder};
  --ink: ${C.ink};
  --dim: ${C.dim};
  --heat: ${C.heat};
  --gold: ${C.gold};
  --brass: ${C.brass};
  --up: ${C.up};
  --alert: ${C.alert};
  --paper: ${C.paper};
  --paper-ink: ${C.paperInk};
  --paper-dim: ${C.paperDim};
  --paper-stamp: ${C.paperStamp};
  --paper-rule: ${C.paperRule};
  --font-sans: "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  --font-serif-zh: "Editorial Serif SC", "Songti SC", "Noto Serif SC", "STSong", Georgia, serif;
  --font-serif: "Instrument Serif", Georgia, serif;
  --font-num: "Big Shoulders Display", "Noto Sans SC", sans-serif;
  --font-mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  --ed-paper: ${E.paperBg};
  --ed-panel: ${E.panelBg};
  --ed-ink: ${E.ink};
  --ed-muted: ${E.inkMuted};
  --ed-accent: ${E.accent};
  --ed-accent-soft: ${E.accentSoft};
  --sky-dark: ${E.skyDark};
  --sky-ink: ${E.skyInk};
  --ed-line: ${E.line};
  --ed-sub-hi: ${edSubActive};
  --ed-sub-kw: ${edSubKw};
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--obsidian); color: var(--ink); font-family: var(--font-sans); -webkit-font-smoothing: antialiased; }
#root { position: relative; width: ${VIDEO_SIZE.width}px; height: ${VIDEO_SIZE.height}px; overflow: hidden; background: var(--obsidian); }
.num-display { font-family: var(--font-num); font-weight: 800; font-variant-numeric: tabular-nums; letter-spacing: 0.02em; }
.tk { display: inline-block; }
.tk.hl { color: var(--gold); box-shadow: inset 0 -10px 0 ${C.heat}5c; border-radius: 4px; padding: 0 2px; }

/* ── Track 0: Full-bleed Visual World (Direct children of #root!) ── */
.bg-video, .bg-image { position: absolute; inset: 0; width: 100%; height: 100%; z-index: 1; overflow: hidden; }
.bg-video { object-fit: cover; }
.bg-image img { width: 100%; height: 100%; object-fit: cover; display: block; transform-origin: 50% 45%; }
.bg-video.hero, .bg-image.hero { opacity: 0.88; }
.bg-video.ambient { opacity: 0.42; filter: saturate(1.08) contrast(1.06); }
.bg-video.dimmed, .bg-image.dimmed { opacity: 0.20; filter: blur(4px) saturate(0.9); }
.scrim { position: absolute; inset: 0; z-index: 2; pointer-events: none;
  background: linear-gradient(180deg, rgba(12,9,7,0.82) 0%, rgba(12,9,7,0.38) 28%, rgba(12,9,7,0.68) 64%, rgba(12,9,7,0.96) 100%); }

/* ── Track 1: Atmospheric Architecture & Parchment Egg Plate ── */
.glow { position: absolute; width: 1440px; height: 1440px; border-radius: 50%; z-index: 3; pointer-events: none; }
.glow.a { left: 260px; top: -720px; background: radial-gradient(circle, ${C.heat}38 0%, ${C.heat}00 62%); }
.glow.b { left: -720px; top: 1080px; background: radial-gradient(circle, ${C.brass}26 0%, ${C.brass}00 60%); }
.orbital-bg { position: absolute; right: -280px; top: 140px; width: 980px; height: 980px; z-index: 3; opacity: 0.055; pointer-events: none; }
.dots { position: absolute; inset: 0; z-index: 3; pointer-events: none;
  background-image: radial-gradient(circle, rgba(255,245,230,0.06) 1.4px, transparent 1.4px); background-size: 48px 48px;
  -webkit-mask-image: linear-gradient(180deg, transparent 0%, #000 22%, #000 76%, transparent 100%); }
.grain { position: absolute; inset: 0; z-index: 4; opacity: 0.028; pointer-events: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='180' height='180' filter='url(%23n)'/%3E%3C/svg%3E"); }
#egg-paper-plate { position: absolute; inset: 0; z-index: 5; opacity: 0; pointer-events: none;
  background: radial-gradient(circle at 85% 15%, rgba(163,50,28,0.10), transparent 52%),
              radial-gradient(circle at 12% 85%, rgba(176,128,47,0.14), transparent 52%),
              var(--paper); }
#egg-paper-plate::after { content: ""; position: absolute; inset: 0; opacity: 0.10;
  background-image: radial-gradient(circle, var(--paper-ink) 1px, transparent 1px); background-size: 20px 20px; }

/* ── Track 2: Persistent Top Broadcast Chrome (y: 220..296, full symmetric width x: 52..1028) ── */
${BRAND_WORDMARK_CSS}
.chrome { position: absolute; top: ${SAFE_ZONES.top}px; left: ${SAFE_ZONES.left}px; right: ${SAFE_ZONES.right}px; z-index: 20; color: var(--ink); }
.chrome-row { display: flex; align-items: center; justify-content: space-between; height: 52px; }
.brand-lock { display: flex; align-items: center; gap: 14px; }
.brand-logo { width: 40px; height: 40px; border-radius: 10px; box-shadow: 0 4px 16px rgba(0,0,0,0.4); }
.brand-lock .brand-wordmark-text { font-size: 37px; }
.brand-sep { width: 1.5px; height: 24px; background: var(--brass); opacity: 0.55; }
.brand-col { font-size: 28px; font-weight: 700; letter-spacing: 3px; display: flex; align-items: center; gap: 10px; }
.brand-col i { width: 10px; height: 10px; border-radius: 50%; background: var(--heat); box-shadow: 0 0 12px var(--heat); }
.chrome-date { display: flex; align-items: center; gap: 12px; }
.date-big { font-size: 38px; line-height: 1; color: var(--gold); }
.vol-pill { font-family: var(--font-mono); font-size: 22px; font-weight: 700; padding: 4px 12px; border-radius: 8px; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,217,160,0.18); color: var(--dim); letter-spacing: 1px; }
.prog-bar { margin-top: 14px; display: flex; gap: 7px; }
.prog-seg { height: 6px; border-radius: 999px; background: rgba(255,255,255,0.16); overflow: hidden; position: relative; }
.prog-seg b { display: block; width: 100%; height: 100%; background: linear-gradient(90deg, var(--heat), var(--gold)); transform-origin: 0 50%; transform: scaleX(0); border-radius: 999px; }
.chapter-row { margin-top: 9px; height: 26px; display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.chapter-badge { position: relative; height: 26px; min-width: 260px; }
.ch-tag { position: absolute; left: 0; top: 0; height: 26px; display: inline-flex; align-items: center; gap: 8px; opacity: 0;
  font-family: var(--font-mono); font-size: 20px; font-weight: 700; letter-spacing: 0.08em; color: var(--gold); white-space: nowrap; }
.ch-tag.is-first { opacity: 1; }
.ch-idx { font-size: 23px; line-height: 1; letter-spacing: 0.04em; }
.ch-dot { opacity: 0.5; }
.ch-name { font-family: var(--font-sans); font-size: 20px; font-weight: 700; letter-spacing: 1.5px; }
.chapter-pips { display: flex; align-items: center; gap: 6px; }
.ch-pip { width: 8px; height: 5px; border-radius: 999px; background: rgba(255,255,255,0.22); opacity: 0.55; }

/* ── Track 3: Active Visual Beat Stage (Full symmetric width x: 52..1028 = 976px) ── */
.beat { position: absolute; inset: 0; z-index: 12; }
.stage { position: absolute; top: 344px; left: ${SAFE_ZONES.left}px; right: ${SAFE_ZONES.right}px; width: ${SAFE_ZONES.contentWidth}px; bottom: ${SAFE_ZONES.bottom + 150}px; display: flex; flex-direction: column; }
.action-stage { right: ${SAFE_ZONES.right}px; width: ${SAFE_ZONES.contentWidth}px; }
.hook-stage { right: ${SAFE_ZONES.right}px; width: ${SAFE_ZONES.contentWidth}px; justify-content: center; padding-bottom: 40px; }
.hook-stage.no-media { justify-content: flex-start; padding-top: 24px; padding-bottom: 12px; }

/* 1. Cold-Open Hook */
.hook-eyebrow { display: inline-flex; align-items: center; gap: 12px; align-self: flex-start; padding: 10px 22px; border-radius: 999px;
  background: rgba(255,106,26,0.24); border: 1.5px solid rgba(255,106,26,0.68); color: var(--gold);
  font-size: 30px; font-weight: 700; letter-spacing: 4px; }
.live-dot { width: 12px; height: 12px; border-radius: 50%; background: var(--heat); box-shadow: 0 0 16px var(--heat); }
.hook-title { margin: 34px 0 0; line-height: 1.22; font-weight: 700; letter-spacing: -0.02em; text-wrap: balance;
  text-shadow: 0 8px 34px rgba(0,0,0,0.72); }
.hook-sub { margin: 24px 0 0; font-size: 38px; line-height: 1.45; color: var(--dim); font-weight: 400; text-wrap: balance; }
.hook-rule { margin-top: 32px; width: 160px; height: 5px; border-radius: 999px; background: linear-gradient(90deg, var(--heat), var(--gold)); transform-origin: 0 50%; }
.hook-teaser { margin-top: 20px; font-size: 32px; font-weight: 700; letter-spacing: 2px; color: var(--gold); }
.hook-arch-card { position: relative; margin-top: 36px; flex: 1; min-height: 280px; border-radius: 26px; overflow: hidden; padding: 28px 32px;
  background: radial-gradient(circle at 82% 30%, ${C.heat}26, transparent 58%), linear-gradient(155deg, rgba(255,217,160,0.05) 0%, rgba(12,9,7,0.72) 100%);
  border: 1.5px solid rgba(255,217,160,0.16); display: flex; flex-direction: column; justify-content: flex-end; }
.hook-arch-date { position: absolute; left: 26px; top: 18px; font-size: 210px; line-height: 0.85; color: var(--gold); opacity: 0.09; letter-spacing: 4px; }
.hook-arch-rings { position: absolute; right: -44px; top: -44px; width: 340px; height: 340px; }
.hook-arch-foot { position: relative; z-index: 2; display: flex; align-items: flex-end; justify-content: space-between; gap: 20px; }
.hook-arch-bars { height: 58px; display: flex; align-items: flex-end; gap: 10px; }
.hook-arch-bars i { width: 16px; border-radius: 5px; background: linear-gradient(180deg, var(--gold), var(--heat)); opacity: 0.78; }
.hook-arch-meta { font-family: var(--font-mono); font-size: 22px; letter-spacing: 3px; color: var(--brass); }

/* Shared Beat Context Header */
.beat-head { display: flex; align-items: center; gap: 14px; flex-wrap: nowrap; min-height: 54px; }
.role-badge { padding: 7px 22px; border-radius: 12px; background: var(--heat); color: #120c08; font-size: 32px; font-weight: 700; letter-spacing: 3px; white-space: nowrap; }
.step-pill { font-size: 34px; line-height: 1; padding: 8px 16px; border-radius: 10px; background: rgba(255,217,160,0.12); border: 1px solid rgba(255,217,160,0.24); color: var(--gold); }
.head-meta { display: flex; align-items: center; gap: 12px; min-width: 0; flex: 1; }
.cat-chip { padding: 5px 14px; border-radius: 8px; background: rgba(217,164,65,0.18); border: 1px solid rgba(217,164,65,0.38); color: var(--gold); font-size: 26px; font-weight: 700; white-space: nowrap; }
.src-tag { font-family: var(--font-mono); font-size: 26px; color: var(--dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.beat-title { margin: 22px 0 0; line-height: 1.28; font-weight: 700; letter-spacing: -0.015em; text-wrap: balance; }
.beat-title.compact { font-size: 48px; margin-top: 18px; }
.stage-visual { margin-top: 26px; flex: 1; min-height: 440px; display: flex; flex-direction: column; }

/* 2. Hero Art Frame & Track-0 Video Aperture */
.art-frame { position: relative; flex: 1; min-height: 440px; border-radius: 26px; overflow: hidden; background: #070504;
  border: 1.5px solid var(--glass-border); box-shadow: 0 28px 72px rgba(0,0,0,0.58); }
.art-frame.compact { min-height: 410px; max-height: 455px; }
.art-img { width: 100%; height: 100%; object-fit: cover; display: block; transform-origin: 50% 45%; }
.art-sheen { position: absolute; inset: 0; background: linear-gradient(135deg, rgba(255,217,160,0.10) 0%, transparent 45%, rgba(0,0,0,0.38) 100%); pointer-events: none; }
.art-credit { position: absolute; right: 18px; bottom: 16px; padding: 6px 14px; border-radius: 8px; background: rgba(10,8,6,0.82);
  font-family: var(--font-mono); font-size: 22px; color: var(--dim); }
.broll-aperture { position: relative; flex: 1; min-height: 420px; border-radius: 26px; border: 1.5px solid rgba(255,217,160,0.28);
  background: linear-gradient(180deg, rgba(12,9,7,0.10) 0%, rgba(12,9,7,0.62) 100%); padding: 26px; display: flex; flex-direction: column; justify-content: space-between; }
.broll-aperture .corner { position: absolute; width: 22px; height: 22px; border-color: var(--gold); border-style: solid; border-width: 0; }
.broll-aperture .tl { top: 14px; left: 14px; border-top-width: 3px; border-left-width: 3px; }
.broll-aperture .tr { top: 14px; right: 14px; border-top-width: 3px; border-right-width: 3px; }
.broll-aperture .bl { bottom: 14px; left: 14px; border-bottom-width: 3px; border-left-width: 3px; }
.broll-aperture .br { bottom: 14px; right: 14px; border-bottom-width: 3px; border-right-width: 3px; }
.aperture-pill { align-self: flex-start; display: inline-flex; align-items: center; gap: 10px; padding: 8px 18px; border-radius: 999px;
  background: rgba(12,9,7,0.74); border: 1px solid rgba(255,217,160,0.22); font-family: var(--font-mono); font-size: 22px; color: var(--gold); letter-spacing: 2px; }
.aperture-pill i { width: 9px; height: 9px; border-radius: 50%; background: var(--heat); }
.aperture-caption { font-size: 38px; font-weight: 700; line-height: 1.38; color: var(--ink); text-shadow: 0 4px 20px rgba(0,0,0,0.8); }

/* 3. KPI Metric Beat */
.kpi-panel { margin-top: 26px; flex: 1; border-radius: 28px; padding: 38px 40px; background: var(--glass);
  border: 1.5px solid var(--glass-border); box-shadow: 0 28px 72px rgba(0,0,0,0.52);
  display: flex; flex-direction: column; justify-content: space-between; }
.kpi-top-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.kpi-kicker { font-family: var(--font-mono); font-size: 24px; letter-spacing: 3px; color: var(--brass); text-transform: uppercase; }
.delta-pill { padding: 8px 20px; border-radius: 999px; font-size: 28px; font-weight: 700; }
.delta-pill.up { background: rgba(56,211,159,0.16); border: 1px solid rgba(56,211,159,0.45); color: var(--up); }
.delta-pill.alert { background: rgba(255,77,61,0.18); border: 1px solid rgba(255,77,61,0.50); color: #ff7a6e; }
.delta-pill.neutral { background: rgba(255,217,160,0.14); border: 1px solid rgba(255,217,160,0.34); color: var(--gold); }
.kpi-hero-row { display: flex; align-items: baseline; gap: 16px; margin-top: 12px; }
.kpi-value { line-height: 0.94; color: var(--gold); text-shadow: 0 0 48px ${C.heat}55; }
.kpi-panel.mood-up .kpi-value { color: var(--up); text-shadow: 0 0 48px rgba(56,211,159,0.35); }
.kpi-panel.mood-alert .kpi-value { color: #ff6e5e; text-shadow: 0 0 48px rgba(255,77,61,0.38); }
.kpi-unit { font-size: 46px; font-weight: 700; color: var(--dim); }
.kpi-label { margin-top: 14px; font-size: 42px; font-weight: 700; line-height: 1.32; color: var(--ink); text-wrap: balance; }
.kpi-chart { width: 100%; height: 148px; margin-top: 22px; display: block; overflow: visible; }
.chart-line { stroke-dasharray: 100; stroke-dashoffset: 100; }
.chart-bar { transform-origin: center bottom; }
.kpi-note { margin-top: 16px; padding-top: 16px; border-top: 1px solid rgba(255,217,160,0.14); font-size: 32px; color: var(--dim); }

/* 4. Comparison Split Beat */
.cmp-stack { margin-top: 28px; flex: 1; display: flex; flex-direction: column; justify-content: center; gap: 18px; }
.cmp-card { border-radius: 24px; padding: 34px 36px; border: 1.5px solid var(--glass-border); }
.cmp-before { background: rgba(255,255,255,0.045); }
.cmp-after { background: linear-gradient(135deg, ${C.heat}22 0%, rgba(23,18,13,0.88) 70%); border-color: ${C.heat}77; border-left: 8px solid var(--heat);
  box-shadow: 0 22px 54px rgba(0,0,0,0.48); }
.cmp-tag { display: inline-block; padding: 6px 16px; border-radius: 8px; background: rgba(255,255,255,0.09); color: var(--dim); font-size: 26px; font-weight: 700; letter-spacing: 3px; }
.cmp-tag.hot { background: var(--heat); color: #120c08; }
.cmp-text { margin-top: 18px; font-size: 44px; font-weight: 700; line-height: 1.36; color: var(--ink); text-wrap: balance; }
.cmp-before .cmp-text { color: var(--dim); }
.cmp-verdict { margin-top: 18px; font-size: 30px; font-weight: 700; color: var(--gold); }
.cmp-arrow { display: flex; justify-content: center; margin: -6px 0; }

/* 5. Source Evidence Window (Uncropped object-fit: contain!) */
.evidence-window { flex: 1; min-height: 440px; border-radius: 24px; overflow: hidden; display: flex; flex-direction: column;
  background: #14110e; border: 1.5px solid rgba(255,217,160,0.24); box-shadow: 0 28px 72px rgba(0,0,0,0.62); }
.evidence-window.compact { min-height: 410px; max-height: 455px; }
.evidence-chrome { height: 54px; padding: 0 20px; background: rgba(255,255,255,0.055); border-bottom: 1px solid rgba(255,255,255,0.09);
  display: flex; align-items: center; gap: 14px; flex-shrink: 0; }
.win-dots { display: flex; gap: 8px; }
.win-dots i { width: 12px; height: 12px; border-radius: 50%; background: rgba(255,217,160,0.28); }
.win-dots i:first-child { background: var(--heat); }
.win-domain { font-family: var(--font-mono); font-size: 23px; color: var(--ink); background: rgba(0,0,0,0.34); padding: 4px 14px; border-radius: 8px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.win-badge { margin-left: auto; font-size: 22px; font-weight: 700; color: var(--gold); padding: 4px 12px; border-radius: 8px; background: rgba(255,106,26,0.18); white-space: nowrap; }
.evidence-viewport { position: relative; flex: 1; overflow: hidden; background: #0b0908; display: flex; align-items: center; justify-content: center; }
.evidence-blur { position: absolute; inset: -10%; width: 120%; height: 120%; object-fit: cover; filter: blur(26px) brightness(0.32); }
.evidence-img { position: relative; z-index: 2; width: 100%; height: 100%; object-fit: contain; padding: 14px; }
.focus-band { position: absolute; left: 0; right: 0; z-index: 3; background: ${C.heat}22; border-top: 3px solid var(--heat); border-bottom: 3px solid var(--heat); box-shadow: 0 0 24px ${C.heat}44; }
.evidence-scan { position: absolute; left: 0; right: 0; top: 15%; height: 4px; z-index: 3; background: linear-gradient(90deg, transparent, var(--gold), transparent); opacity: 0.7; }
.evidence-credit { padding: 10px 20px; font-family: var(--font-mono); font-size: 21px; color: var(--dim); background: rgba(0,0,0,0.45); border-top: 1px solid rgba(255,255,255,0.06); }
.dossier-body { flex: 1; padding: 36px 38px; display: flex; flex-direction: column; justify-content: center; gap: 22px;
  background: radial-gradient(circle at 90% 10%, ${C.heat}1a, transparent 55%), #130f0c; }
.dossier-kicker { font-family: var(--font-mono); font-size: 23px; letter-spacing: 3px; color: var(--brass); }
.dossier-excerpt { font-size: 44px; font-weight: 700; line-height: 1.4; color: var(--ink); text-wrap: balance; }
.dossier-lines { display: flex; flex-direction: column; gap: 10px; opacity: 0.25; }
.dossier-lines span { height: 8px; border-radius: 4px; background: var(--dim); width: 88%; }
.dossier-lines span.short { width: 52%; }

/* 6. Editorial Insight Beat */
.insight-stage { justify-content: flex-start; }
.insight-slab { margin-top: 30px; flex: 1; border-radius: 30px; padding: 48px 44px; background: var(--glass);
  border: 1.5px solid var(--glass-border); border-left: 8px solid var(--brass);
  box-shadow: 0 30px 80px rgba(0,0,0,0.55); display: flex; flex-direction: column; justify-content: center; position: relative; }
.insight-kicker { display: flex; align-items: center; gap: 14px; font-size: 28px; font-weight: 700; letter-spacing: 4px; color: var(--gold); }
.insight-kicker .rule { width: 36px; height: 3px; background: var(--heat); border-radius: 2px; }
.insight-quote-mark { position: absolute; right: 36px; top: 10px; font-family: var(--font-serif); font-style: italic; font-size: 210px; line-height: 1; color: var(--brass); opacity: 0.22; }
.insight-copy { margin: 28px 0 0; font-weight: 700; line-height: 1.42; color: var(--ink); text-wrap: balance; position: relative; z-index: 2; }
.insight-foot { margin-top: 34px; display: flex; align-items: center; gap: 10px; font-size: 28px; color: var(--dim); }
.insight-attr { font-weight: 700; color: var(--gold); }

/* 7. What's Next Timeline Beat */
.next-list { list-style: none; margin: 32px 0 0; padding: 0; display: flex; flex-direction: column; gap: 22px; position: relative; }
.next-list::before { content: ""; position: absolute; left: 42px; top: 24px; bottom: 24px; width: 3px; background: linear-gradient(180deg, var(--heat), rgba(217,164,65,0.18)); }
.next-item { display: flex; align-items: center; gap: 24px; padding: 28px 30px; border-radius: 22px; background: var(--glass);
  border: 1.5px solid var(--glass-border); position: relative; z-index: 2; }
.next-num { width: 64px; height: 64px; border-radius: 16px; flex-shrink: 0; background: ${C.heat}26; border: 1.5px solid var(--heat);
  color: var(--gold); font-size: 40px; display: flex; align-items: center; justify-content: center; }
.next-text { font-size: 40px; font-weight: 700; line-height: 1.36; color: var(--ink); text-wrap: balance; }

/* 8. Rapid-Fire Spotlight Card (Full symmetric 976px width, Zero Cramped Lists!) */
.rapid-bar { display: flex; align-items: center; gap: 18px; }
.rapid-counter { font-size: 46px; line-height: 1; color: var(--gold); }
.rapid-counter em { font-style: normal; font-size: 32px; color: var(--dim); margin-left: 2px; }
.rapid-dots { margin-left: auto; display: flex; align-items: center; gap: 10px; }
.rapid-dots i { display: block; width: 14px; height: 10px; border-radius: 999px; background: rgba(255,255,255,0.18); }
.rapid-dots i.done { background: var(--brass); }
.rapid-dots i.active { width: 48px; background: linear-gradient(90deg, var(--heat), var(--gold)); box-shadow: 0 0 14px ${C.heat}70; }
.rapid-card-shell { margin-top: 22px; flex: 1; display: flex; flex-direction: column; gap: 22px; }
.rapid-visual { height: 445px; display: flex; flex-direction: column; }
.rapid-body { position: relative; flex: 1; border-radius: 26px; padding: 30px 34px; background: var(--glass);
  border: 1.5px solid var(--glass-border); overflow: hidden; display: flex; flex-direction: column; justify-content: center; }
.rapid-watermark { position: absolute; right: 24px; top: -10px; font-size: 170px; line-height: 1; color: var(--heat); opacity: 0.08; pointer-events: none; }
.rapid-meta { display: flex; align-items: center; gap: 12px; position: relative; z-index: 2; }
.rapid-title { margin: 16px 0 0; font-weight: 700; line-height: 1.3; color: var(--ink); text-wrap: balance; position: relative; z-index: 2; }
.rapid-punch { margin-top: 18px; display: inline-flex; align-items: center; gap: 12px; align-self: flex-start; padding: 10px 18px;
  border-radius: 12px; background: ${C.heat}1f; border: 1px solid ${C.heat}55; font-size: 30px; font-weight: 700; color: var(--gold); position: relative; z-index: 2; }
.punch-bar { width: 6px; height: 28px; border-radius: 3px; background: var(--heat); }

/* 9. Zero-Image Resilience Procedural Cards */
.proc-card { position: relative; flex: 1; min-height: 410px; border-radius: 26px; padding: 34px 36px; overflow: hidden;
  background: radial-gradient(circle at 85% 18%, ${C.heat}24, transparent 58%), linear-gradient(150deg, #1b140e 0%, #0e0a07 100%);
  border: 1.5px solid var(--glass-border); box-shadow: 0 24px 64px rgba(0,0,0,0.52); display: flex; flex-direction: column; justify-content: center; }
.proc-card.compact { min-height: 410px; max-height: 445px; padding: 28px 32px; }
.proc-eyebrow { font-family: var(--font-mono); font-size: 22px; letter-spacing: 3px; color: var(--brass); text-transform: uppercase; position: relative; z-index: 2; }
.radar-svg { position: absolute; right: -70px; top: -50px; width: 420px; height: 420px; pointer-events: none; }
.proc-stat-val { margin-top: 10px; line-height: 0.96; color: var(--gold); text-shadow: 0 0 42px ${C.heat}55; position: relative; z-index: 2; }
.proc-stat-unit { font-family: var(--font-sans); font-size: 40px; color: var(--dim); margin-left: 10px; }
.proc-stat-label { margin-top: 14px; font-size: 38px; font-weight: 700; line-height: 1.32; color: var(--ink); position: relative; z-index: 2; text-wrap: balance; }
.proc-bars { margin-top: 24px; height: 54px; display: flex; align-items: flex-end; gap: 12px; position: relative; z-index: 2; }
.proc-bars i { width: 22px; border-radius: 6px; background: linear-gradient(180deg, var(--gold), var(--heat)); opacity: 0.85; }
.proc-vs { gap: 14px; }
.vs-box { padding: 20px 24px; border-radius: 18px; background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.10); }
.vs-box.after { background: ${C.heat}1d; border-color: ${C.heat}66; border-left: 6px solid var(--heat); }
.vs-tag { font-size: 22px; font-weight: 700; letter-spacing: 2px; color: var(--dim); }
.vs-tag.hot { color: var(--gold); }
.vs-copy { margin-top: 8px; font-size: 34px; font-weight: 700; line-height: 1.32; color: var(--ink); }
.vs-bridge { display: flex; align-items: center; justify-content: center; gap: 12px; color: var(--heat); }
.vs-pill { font-family: var(--font-num); font-size: 32px; padding: 2px 14px; border-radius: 999px; background: var(--heat); color: #120c08; }
.entity-grid { margin-top: 20px; display: grid; grid-template-columns: repeat(2, 1fr); gap: 16px; position: relative; z-index: 2; }
.entity-grid.count-1 { grid-template-columns: 1fr; }
.entity-tile { position: relative; padding: 24px 24px; border-radius: 18px; background: rgba(255,255,255,0.045); border: 1px solid rgba(255,217,160,0.18); }
.entity-tile.primary { background: ${C.heat}1c; border-color: ${C.heat}66; }
.entity-role { display: block; font-family: var(--font-mono); font-size: 19px; letter-spacing: 2px; color: var(--dim); }
.entity-name { display: block; margin-top: 8px; font-size: 36px; font-weight: 700; color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.entity-dot { position: absolute; right: 18px; top: 18px; width: 10px; height: 10px; border-radius: 50%; background: var(--brass); }
.entity-tile.primary .entity-dot { background: var(--heat); box-shadow: 0 0 12px var(--heat); }
.proc-telemetry { margin-top: 20px; font-family: var(--font-mono); font-size: 21px; letter-spacing: 2px; color: var(--dim); opacity: 0.78; }
.proc-quote { border-left: 7px solid var(--brass); }
.quote-mark { font-family: var(--font-serif); font-style: italic; font-size: 130px; line-height: 0.75; color: var(--brass); opacity: 0.45; }
.quote-body { margin-top: 8px; font-weight: 700; line-height: 1.38; color: var(--ink); text-wrap: balance; }
.quote-attr { margin-top: 22px; display: flex; align-items: center; gap: 12px; font-size: 26px; color: var(--gold); }
.quote-rule { width: 28px; height: 3px; background: var(--heat); border-radius: 2px; }
.quote-role { color: var(--dim); font-weight: 400; }

/* 10. Wry Egg Closer (Warm Parchment Aesthetic Flip!) */
.egg-stage { color: var(--paper-ink); }
.egg-header { display: flex; align-items: center; gap: 22px; }
.egg-stamp { display: inline-block; padding: 10px 28px; border-radius: 12px; border: 4px solid var(--paper-stamp); color: var(--paper-stamp);
  background: rgba(163,50,28,0.08); font-size: 46px; font-weight: 700; letter-spacing: 6px; box-shadow: inset 0 0 0 2px rgba(163,50,28,0.22); }
.egg-subtag { font-size: 32px; font-weight: 700; color: var(--paper-dim); letter-spacing: 2px; }
.egg-title { margin: 28px 0 0; line-height: 1.28; font-weight: 700; color: var(--paper-ink); text-wrap: balance; }
.egg-title .tk.hl { color: var(--paper-stamp); box-shadow: inset 0 -10px 0 rgba(163,50,28,0.22); }
.egg-src { margin-top: 14px; font-family: var(--font-mono); font-size: 26px; color: var(--paper-dim); }
.egg-frame { margin-top: 24px; flex: 1; display: flex; align-items: flex-start; justify-content: center; padding-top: 12px; }
.polaroid { width: 100%; background: #fbf7ee; padding: 20px 20px 26px; border-radius: 20px; border: 2px solid var(--paper-rule);
  box-shadow: 0 24px 54px rgba(42,31,22,0.20); transform-origin: 50% 40%; }
.polaroid img { width: 100%; height: 440px; object-fit: cover; border-radius: 10px; display: block; }
.polaroid.text-only { min-height: 460px; padding: 44px 44px 34px; display: flex; flex-direction: column; justify-content: space-between;
  border-left: 8px solid var(--paper-stamp); }
.polaroid-kicker { display: flex; align-items: center; gap: 12px; font-family: var(--font-mono); font-size: 24px; font-weight: 700; letter-spacing: 3px; color: var(--paper-stamp); }
.polaroid-kicker span { font-family: var(--font-serif); font-style: italic; font-size: 64px; line-height: 0.6; }
.polaroid-quote { margin: 18px 0; font-size: 48px; font-weight: 700; line-height: 1.42; color: var(--paper-ink); text-wrap: balance; }
.polaroid-quote .tk.hl { color: var(--paper-stamp); box-shadow: inset 0 -10px 0 rgba(163,50,28,0.18); }
.polaroid-foot { display: flex; align-items: center; gap: 16px; }
.polaroid-rule { flex: 1; height: 2px; background: var(--paper-rule); }
.polaroid-cap { font-family: var(--font-mono); font-size: 24px; color: var(--paper-dim); letter-spacing: 2px; }

/* 11. Interactive Closing CTA */
.cta-stage { justify-content: center; gap: 44px; padding: 10px 0 18px; }
.cta-debate-card { border-radius: 28px; padding: 38px 38px; background: var(--glass); border: 1.5px solid ${C.heat}55;
  box-shadow: 0 28px 72px rgba(0,0,0,0.55); }
.cta-pill { display: inline-flex; align-items: center; gap: 10px; padding: 8px 20px; border-radius: 999px; background: var(--heat); color: #120c08; font-size: 28px; font-weight: 700; letter-spacing: 2px; }
.cta-question { margin: 24px 0 0; line-height: 1.35; font-weight: 700; color: var(--ink); text-wrap: balance; }
.cta-options { margin-top: 28px; display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.cta-opt { display: flex; align-items: center; gap: 12px; padding: 16px 20px; border-radius: 16px; font-size: 30px; font-weight: 700;
  background: rgba(255,255,255,0.06); border: 1.5px solid rgba(255,217,160,0.24); color: var(--ink); }
.cta-opt b { width: 38px; height: 38px; border-radius: 10px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; font-family: var(--font-num); font-size: 28px; }
.cta-opt.opt-a b { background: var(--heat); color: #120c08; }
.cta-opt.opt-b b { background: rgba(255,217,160,0.22); color: var(--gold); }
.cta-brand-lockup { display: flex; flex-direction: column; align-items: flex-start; gap: 18px; padding: 26px 34px; border-radius: 26px;
  background: rgba(255,255,255,0.035); border: 1px solid rgba(255,217,160,0.14); }
.cta-logo-wrap { display: flex; align-items: center; gap: 22px; }
.cta-logo { width: 84px; height: 84px; border-radius: 20px; box-shadow: 0 12px 32px rgba(0,0,0,0.5); }
.cta-wordmark .brand-wordmark-text { font-size: 68px; color: var(--ink); }
.cta-link-bar { font-size: 34px; color: var(--dim); }
.cta-link-bar b { color: var(--gold); font-weight: 700; letter-spacing: 1px; }
.cta-cadence { font-family: var(--font-mono); font-size: 26px; letter-spacing: 2px; color: var(--dim); opacity: 0.85; }

/* ── Track 4: SOTA Broadcast Subtitles (Full symmetric centered x: 52..1028, bottom: 420px) ── */
.sub { position: absolute; left: ${SAFE_ZONES.left}px; right: ${SAFE_ZONES.right}px; bottom: ${SAFE_ZONES.subtitleBottom}px; z-index: 30;
  display: flex; justify-content: center; pointer-events: none; }
.sub-pill { margin: 0; max-width: ${SAFE_ZONES.contentWidth}px; padding: 14px 28px; border-radius: 18px;
  background: rgba(10, 8, 6, 0.90); border: 1px solid rgba(255, 217, 160, 0.18);
  box-shadow: 0 12px 34px rgba(0,0,0,0.58);
  text-align: center; font-size: 52px; line-height: 1.32; font-weight: 700; letter-spacing: 0.02em; color: #ede6da; white-space: nowrap; }
.tk-grp { display: inline-block; white-space: nowrap; }
.sub.on-paper .sub-pill { background: #15110d; border-color: rgba(217,164,65,0.45); box-shadow: 0 14px 34px rgba(42,31,22,0.34); }
.sub .w { display: inline-block; color: #ede6da; opacity: 0.92; will-change: transform, color; }
.sub .w.kw { border-bottom: 3px solid transparent; padding: 0 3px; border-radius: 6px; }

/* ── Preview-Only WeChat Channels Safe-Zone Overlay Mask ── */
#wx-safe-overlay { position: absolute; inset: 0; z-index: 60; pointer-events: none; display: none; font-family: var(--font-sans); }
#wx-safe-overlay.visible { display: block; }
.wx-top-bar { position: absolute; top: 0; left: 0; right: 0; height: ${SAFE_ZONES.top}px; background: rgba(255,60,60,0.14); border-bottom: 2px dashed rgba(255,110,90,0.85); padding: 18px 44px; display: flex; flex-direction: column; justify-content: space-between; }
.wx-status { display: flex; align-items: center; justify-content: space-between; font-size: 30px; font-weight: 700; color: rgba(255,255,255,0.75); }
.wx-island { width: 230px; height: 52px; border-radius: 26px; background: rgba(0,0,0,0.78); }
.wx-nav { display: flex; align-items: center; justify-content: space-between; font-size: 38px; color: rgba(255,255,255,0.72); }
.wx-tabs { display: flex; gap: 36px; font-size: 34px; font-style: normal; }
.wx-tabs i { font-style: normal; opacity: 0.6; }
.wx-tabs i.on { opacity: 1; font-weight: 700; border-bottom: 4px solid #fff; padding-bottom: 4px; }
.wx-guide-label { font-family: var(--font-mono); font-size: 20px; font-weight: 700; color: #ff8c7a; letter-spacing: 1px; }
.wx-right-rail { position: absolute; right: 0; top: 860px; bottom: 360px; width: ${SAFE_ZONES.rightAction}px; background: rgba(255,60,60,0.16); border-left: 2px dashed rgba(255,110,90,0.85);
  display: flex; flex-direction: column; align-items: center; justify-content: space-evenly; padding: 16px 0; }
.wx-rail-tag { font-family: var(--font-mono); font-size: 18px; font-weight: 700; color: #ff8c7a; text-align: center; line-height: 1.25; }
.wx-btn { display: flex; flex-direction: column; align-items: center; gap: 6px; color: rgba(255,255,255,0.82); }
.wx-btn i { font-style: normal; font-size: 46px; line-height: 1; }
.wx-btn span { font-size: 24px; font-weight: 700; }
.wx-btn.avatar { position: relative; width: 96px; height: 96px; border-radius: 50%; background: #1e1812; border: 3px solid #fff; justify-content: center; }
.wx-btn.avatar span { font-size: 22px; }
.wx-btn.avatar b { position: absolute; bottom: -14px; width: 34px; height: 34px; border-radius: 50%; background: #fa5151; color: #fff; font-size: 24px; display: flex; align-items: center; justify-content: center; }
.wx-bottom-bar { position: absolute; left: 0; right: 0; bottom: 0; height: ${SAFE_ZONES.bottom}px; background: rgba(255,60,60,0.14); border-top: 2px dashed rgba(255,110,90,0.85);
  padding: 20px 180px 48px 56px; display: flex; flex-direction: column; justify-content: flex-end; gap: 14px; color: rgba(255,255,255,0.78); }
.wx-anchor { align-self: flex-start; padding: 8px 18px; border-radius: 10px; background: rgba(0,0,0,0.48); font-size: 26px; }
.wx-author { font-size: 36px; font-weight: 700; }
.wx-desc { font-size: 30px; line-height: 1.38; opacity: 0.85; }
.wx-scrubber { margin-top: 12px; height: 6px; border-radius: 3px; background: rgba(255,255,255,0.22); }
.wx-scrubber i { display: block; width: 36%; height: 100%; background: #fff; border-radius: 3px; }

/* ══════════════════════════════════════════════════════════════════════════════
   MORNING EDITORIAL PLATE MODE ("editorial_plate") — Newsletter × Daily Plate Twin
   ══════════════════════════════════════════════════════════════════════════════ */
#root.style-editorial {
  --heat: ${E.accent};
  --gold: ${E.accent};
  --up: #167959;
  --alert: #b8293d;
  background: radial-gradient(circle at 88% 12%, ${E.accentSoft}99 0%, transparent 48%),
              radial-gradient(circle at 10% 88%, ${E.accentSoft}66 0%, transparent 46%),
              var(--ed-paper);
  color: var(--ed-ink);
}
#root.style-editorial .wx-guide-label,
#root.style-editorial .wx-rail-tag { color: #b8293d; }
#root.style-editorial .wx-top-bar,
#root.style-editorial .wx-right-rail,
#root.style-editorial .wx-bottom-bar { background: rgba(184, 41, 61, 0.12); text-shadow: 0 1px 4px rgba(20, 12, 14, 0.42); }
#root.style-editorial .scrim,
#root.style-editorial .glow,
#root.style-editorial .orbital-bg,
#root.style-editorial .dots { display: none; }
#root.style-editorial .grain { opacity: 0.018; }
#root.style-editorial .bg-video.plate-slot {
  left: ${SAFE_ZONES.left}px; top: 346px; width: ${SAFE_ZONES.contentWidth}px; height: 472px;
  inset: auto; border-radius: 24px; opacity: 1; z-index: 10;
  box-shadow: 0 20px 52px rgba(26, 20, 23, 0.14);
}
#root.style-editorial .bg-video.ambient { opacity: 0.14; filter: saturate(0.85) brightness(1.1); }
#root.style-editorial .bg-video.dimmed { opacity: 0.08; filter: blur(6px); }

/* Inverted Dramatic Observatory Sky Plate for egg_punchline */
#root.style-editorial #egg-paper-plate {
  background: radial-gradient(circle at 82% 18%, rgba(255,143,171,0.14), transparent 50%),
              radial-gradient(circle at 18% 82%, rgba(96,165,250,0.12), transparent 52%),
              var(--sky-dark);
}
#root.style-editorial #egg-paper-plate::after {
  opacity: 0.14;
  background-image: radial-gradient(circle, rgba(255,255,255,0.55) 1.2px, transparent 1.2px);
  background-size: 36px 36px;
}

/* Highlight underline on light morning paper: crisp archival highlighter stroke (zero neon glow) */
#root.style-editorial .tk.hl {
  color: var(--ed-accent);
  box-shadow: inset 0 -12px 0 ${E.accent}2e;
  border-radius: 4px;
  padding: 0 2px;
}

/* Track 2: Morning Editorial Top Chrome */
#root.style-editorial .chrome { color: var(--ed-ink); }
#root.style-editorial .chrome .wordmark-slash,
#root.style-editorial .ed-brand-bridge .wordmark-slash {
  color: #b8842a;
  background: linear-gradient(160deg, #e0b354 8%, #bc862a 56%, #8c5e14 100%);
  -webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent;
}
#root.style-editorial .brand-logo { box-shadow: 0 4px 12px rgba(26,20,23,0.14); }
#root.style-editorial .brand-sep { background: var(--ed-line); opacity: 1; }
#root.style-editorial .brand-col { font-family: var(--font-mono); font-size: 24px; letter-spacing: 2px; color: var(--ed-accent); }
#root.style-editorial .brand-col i { background: var(--ed-accent); box-shadow: none; width: 8px; height: 8px; }
#root.style-editorial .date-big { color: var(--ed-accent); }
#root.style-editorial .vol-pill { background: var(--ed-panel); border-color: var(--ed-line); color: var(--ed-muted); }
#root.style-editorial .prog-seg { height: 6px; background: var(--ed-line); }
#root.style-editorial .prog-seg b { background: linear-gradient(90deg, var(--ed-accent) 0%, #c89438 100%); }
#root.style-editorial .ch-tag { color: var(--ed-accent); }
#root.style-editorial .ch-name { color: var(--ed-ink); }
#root.style-editorial .ch-pip { background: var(--ed-line); }

/* 1. Editorial Cold-Open Hook (Twin of Newsletter Masthead) */
.ed-hook-stage { justify-content: flex-start; padding-top: 2px; }
.ed-plate-window {
  position: relative; width: 100%; height: 472px; border-radius: 24px; overflow: hidden;
  border: 1.5px solid var(--ed-line); background: var(--sky-dark);
  box-shadow: 0 20px 52px rgba(26, 20, 23, 0.14); flex-shrink: 0;
}
.ed-plate-window.video-cutout { background: transparent; box-shadow: none; }
.ed-plate-img { width: 100%; height: 100%; object-fit: cover; object-position: 50% 44%; display: block; transform-origin: 48% 44%; }
.ed-plate-fallback {
  width: 100%; height: 100%; padding: 36px; display: flex; flex-direction: column; justify-content: flex-end;
  background: linear-gradient(145deg, var(--sky-dark) 0%, var(--ed-accent) 100%); color: var(--sky-ink);
}
.ed-plate-fallback-date { font-size: 168px; line-height: 0.9; opacity: 0.25; }
.ed-plate-fallback-sub { font-family: var(--font-mono); font-size: 24px; letter-spacing: 3px; opacity: 0.85; }
.ed-plate-brand-scrim {
  position: absolute; inset: 0; pointer-events: none;
  background: radial-gradient(ellipse 54% 44% at 0% 0%, rgba(10,16,22,0.74) 0%, rgba(10,16,22,0.28) 55%, transparent 100%),
              linear-gradient(180deg, rgba(12,18,24,0.16) 0%, transparent 42%, rgba(12,18,24,0.18) 100%);
}
.ed-plate-brand { position: absolute; left: 28px; top: 24px; z-index: 4; display: flex; align-items: center; gap: 16px; color: #ffffff; }
.ed-plate-logo { width: 52px; height: 52px; border-radius: 13px; box-shadow: 0 6px 18px rgba(0,0,0,0.40); }
.ed-plate-brand .brand-wordmark-text { font-size: 50px; color: #ffffff; filter: drop-shadow(0 2px 10px rgba(0,0,0,0.52)); }
.ed-plate-pill {
  position: absolute; right: 22px; top: 24px; z-index: 4;
  padding: 8px 20px; border-radius: 999px;
  background: rgba(18, 44, 55, 0.84); border: 1px solid rgba(255,255,255,0.28);
  color: #f8fafc; font-size: 25px; font-weight: 700; letter-spacing: 2px;
}
.ed-kicker-line {
  margin-top: 30px; font-family: var(--font-mono); font-size: 26px; font-weight: 600;
  letter-spacing: 0.06em; color: var(--ed-accent);
}
.ed-hook-title {
  margin: 18px 0 0; font-family: var(--font-serif-zh); font-weight: 900; line-height: 1.28;
  color: var(--ed-ink); letter-spacing: 0.01em; text-wrap: balance;
}
.ed-hook-sub {
  margin: 18px 0 0; font-size: 34px; line-height: 1.5; color: var(--ed-muted); font-weight: 400; text-wrap: balance;
}
.ed-hook-teaser {
  margin-top: auto; padding-top: 20px; border-top: 1.5px solid var(--ed-line);
  display: flex; align-items: center; justify-content: space-between;
  font-size: 28px; font-weight: 600; color: var(--ed-muted);
}
.ed-hook-arrow { font-family: var(--font-mono); font-size: 25px; font-weight: 700; color: var(--ed-accent); }

/* Shared Beat Chrome & Serif Headings on Light Paper */
#root.style-editorial .role-badge { background: var(--ed-accent); color: #ffffff; border-radius: 10px; font-size: 29px; letter-spacing: 2px; }
#root.style-editorial .step-pill { background: var(--ed-panel); border-color: var(--ed-line); color: var(--ed-accent); }
#root.style-editorial .cat-chip { background: var(--ed-accent-soft); border-color: var(--ed-line); color: var(--ed-accent); }
#root.style-editorial .src-tag { color: var(--ed-muted); }
#root.style-editorial .beat-title,
#root.style-editorial .rapid-title,
#root.style-editorial .cta-question,
#root.style-editorial .insight-copy { font-family: var(--font-serif-zh); font-weight: 700; color: var(--ed-ink); letter-spacing: 0.01em; }

/* Elevated Archival Panels */
#root.style-editorial .art-frame { background: var(--ed-panel); border-color: var(--ed-line); box-shadow: 0 20px 48px rgba(26,20,23,0.10); }
#root.style-editorial .art-sheen { background: linear-gradient(180deg, rgba(255,255,255,0.06) 0%, transparent 50%, rgba(26,20,23,0.18) 100%); }
#root.style-editorial .art-credit { background: rgba(255,250,251,0.88); color: var(--ed-muted); border: 1px solid var(--ed-line); }
#root.style-editorial .broll-aperture { border-color: var(--ed-line); background: linear-gradient(180deg, rgba(250,240,242,0.06), rgba(21,42,56,0.52)); }
#root.style-editorial .broll-aperture .corner { border-color: var(--ed-accent); }

/* KPI Metric on Light Paper */
#root.style-editorial .kpi-panel {
  position: relative; overflow: hidden;
  background: var(--ed-panel); border-color: var(--ed-line);
  box-shadow: 0 18px 46px rgba(26,20,23,0.08); backdrop-filter: none;
}
#root.style-editorial .kpi-panel::before,
#root.style-editorial .evidence-window::before,
#root.style-editorial .proc-card::before,
#root.style-editorial .cta-debate-card::before {
  content: ""; position: absolute; left: 0; right: 0; top: 0; height: 5px; background: var(--ed-accent); z-index: 4; pointer-events: none;
}
#root.style-editorial .proc-quote::before { display: none; }
#root.style-editorial .kpi-kicker { color: var(--ed-accent); }
#root.style-editorial .kpi-value { color: var(--ed-accent); text-shadow: none; }
#root.style-editorial .kpi-panel.mood-up .kpi-value { color: #167959; }
#root.style-editorial .kpi-panel.mood-alert .kpi-value { color: #b8293d; }
#root.style-editorial .delta-pill.up { background: #e3f7ef; border-color: #9be2c8; color: #126248; }
#root.style-editorial .delta-pill.alert { background: #fce7ea; border-color: #f3b5be; color: #a11f32; }
#root.style-editorial .delta-pill.neutral { background: var(--ed-accent-soft); border-color: var(--ed-line); color: var(--ed-accent); }
#root.style-editorial .kpi-unit { color: var(--ed-muted); }
#root.style-editorial .kpi-label { font-family: var(--font-serif-zh); color: var(--ed-ink); }
#root.style-editorial .kpi-chart line { stroke: var(--ed-line); }
#root.style-editorial .kpi-chart .chart-dot { stroke: var(--ed-panel); }
#root.style-editorial .kpi-note { border-top-color: var(--ed-line); color: var(--ed-muted); }

/* Comparison Split on Light Paper */
#root.style-editorial .cmp-card { backdrop-filter: none; border-color: var(--ed-line); box-shadow: 0 12px 30px rgba(26,20,23,0.06); }
#root.style-editorial .cmp-before { background: var(--ed-accent-soft); border-style: dashed; }
#root.style-editorial .cmp-before .cmp-tag { background: rgba(26,20,23,0.08); color: var(--ed-muted); }
#root.style-editorial .cmp-before .cmp-text { color: var(--ed-muted); }
#root.style-editorial .cmp-after { background: var(--ed-panel); border-color: var(--ed-line); border-left: 8px solid var(--ed-accent); box-shadow: 0 20px 46px rgba(26,20,23,0.10); }
#root.style-editorial .cmp-tag.hot { background: var(--ed-accent); color: #ffffff; }
#root.style-editorial .cmp-after .cmp-text { font-family: var(--font-serif-zh); color: var(--ed-ink); }
#root.style-editorial .cmp-verdict { color: var(--ed-accent); }
#root.style-editorial .cmp-arrow circle { fill: var(--ed-panel); stroke: var(--ed-accent); }
#root.style-editorial .cmp-arrow path { stroke: var(--ed-accent); }

/* Source Evidence Window on Light Paper */
#root.style-editorial .evidence-window {
  position: relative; overflow: hidden;
  background: var(--ed-panel); border-color: var(--ed-line);
  box-shadow: 0 20px 48px rgba(26,20,23,0.10);
}
#root.style-editorial .evidence-chrome { background: var(--ed-paper); border-bottom-color: var(--ed-line); }
#root.style-editorial .win-dots i { background: var(--ed-line); }
#root.style-editorial .win-dots i:first-child { background: var(--ed-accent); }
#root.style-editorial .win-domain { background: var(--ed-panel); color: var(--ed-ink); border: 1px solid var(--ed-line); }
#root.style-editorial .win-badge { background: var(--ed-accent-soft); color: var(--ed-accent); }
#root.style-editorial .evidence-viewport { background: var(--ed-paper); }
#root.style-editorial .evidence-blur { filter: blur(26px) brightness(1.06) opacity(0.32); }
#root.style-editorial .focus-band { background: ${E.accentSoft}88; border-color: var(--ed-accent); box-shadow: none; }
#root.style-editorial .evidence-credit { background: var(--ed-paper); color: var(--ed-muted); border-top-color: var(--ed-line); }
#root.style-editorial .dossier-body { background: var(--ed-panel); }
#root.style-editorial .dossier-kicker { color: var(--ed-accent); }
#root.style-editorial .dossier-excerpt { font-family: var(--font-serif-zh); color: var(--ed-ink); }
#root.style-editorial .dossier-lines span { background: var(--ed-line); opacity: 1; }

/* Literary Pull-Quote Insight Slab */
#root.style-editorial .insight-slab {
  background: var(--ed-panel); border-color: var(--ed-line); border-left: 8px solid var(--ed-accent);
  box-shadow: 0 22px 54px rgba(26,20,23,0.09); backdrop-filter: none;
}
#root.style-editorial .insight-kicker { font-family: var(--font-mono); color: var(--ed-accent); font-size: 25px; letter-spacing: 3px; }
#root.style-editorial .insight-kicker .rule { background: var(--ed-accent); }
#root.style-editorial .insight-quote-mark { color: var(--ed-accent); opacity: 0.14; }
#root.style-editorial .insight-attr { color: var(--ed-accent); }
#root.style-editorial .insight-role { color: var(--ed-muted); }

/* What's Next Timeline on Light Paper */
#root.style-editorial .next-list::before { background: linear-gradient(180deg, var(--ed-accent), var(--ed-line)); }
#root.style-editorial .next-item { background: var(--ed-panel); border-color: var(--ed-line); box-shadow: 0 12px 28px rgba(26,20,23,0.06); backdrop-filter: none; }
#root.style-editorial .next-num { background: var(--ed-accent-soft); border-color: var(--ed-accent); color: var(--ed-accent); }
#root.style-editorial .next-text { font-family: var(--font-serif-zh); color: var(--ed-ink); }

/* Rapid-Fire Spotlight Card on Light Paper */
#root.style-editorial .rapid-counter { color: var(--ed-ink); }
#root.style-editorial .rapid-counter em { color: var(--ed-muted); }
#root.style-editorial .rapid-dots i { background: var(--ed-line); }
#root.style-editorial .rapid-dots i.done { background: var(--ed-muted); opacity: 0.55; }
#root.style-editorial .rapid-dots i.active { background: var(--ed-accent); box-shadow: none; }
#root.style-editorial .rapid-body { background: var(--ed-panel); border-color: var(--ed-line); box-shadow: 0 18px 44px rgba(26,20,23,0.08); backdrop-filter: none; }
#root.style-editorial .rapid-watermark { color: var(--ed-accent); opacity: 0.08; }
#root.style-editorial .rapid-punch { background: var(--ed-accent-soft); border-color: var(--ed-line); color: var(--ed-accent); }
#root.style-editorial .punch-bar { background: var(--ed-accent); }

/* Zero-Image Procedural Cards on Light Paper */
#root.style-editorial .proc-card {
  position: relative; overflow: hidden;
  background: radial-gradient(circle at 86% 18%, ${E.accentSoft}cc, transparent 58%), var(--ed-panel);
  border-color: var(--ed-line);
  box-shadow: 0 18px 44px rgba(26,20,23,0.08);
}
#root.style-editorial .proc-eyebrow { color: var(--ed-accent); }
#root.style-editorial .radar-svg circle, #root.style-editorial .radar-svg line { stroke: var(--ed-accent); }
#root.style-editorial .proc-stat-val { color: var(--ed-accent); text-shadow: none; }
#root.style-editorial .proc-stat-unit { color: var(--ed-muted); }
#root.style-editorial .proc-stat-label { font-family: var(--font-serif-zh); color: var(--ed-ink); }
#root.style-editorial .proc-bars i { background: linear-gradient(180deg, var(--ed-accent), ${E.accent}88); opacity: 0.82; }
#root.style-editorial .vs-box { background: var(--ed-paper); border-color: var(--ed-line); }
#root.style-editorial .vs-box.after { background: var(--ed-panel); border-color: var(--ed-line); border-left: 6px solid var(--ed-accent); }
#root.style-editorial .vs-tag { color: var(--ed-muted); }
#root.style-editorial .vs-tag.hot { color: var(--ed-accent); }
#root.style-editorial .vs-copy { color: var(--ed-ink); font-family: var(--font-serif-zh); }
#root.style-editorial .vs-bridge { color: var(--ed-accent); }
#root.style-editorial .vs-pill { background: var(--ed-accent); color: #ffffff; }
#root.style-editorial .entity-tile { background: var(--ed-paper); border-color: var(--ed-line); }
#root.style-editorial .entity-tile.primary { background: var(--ed-accent-soft); border-color: var(--ed-accent); }
#root.style-editorial .entity-role { color: var(--ed-muted); }
#root.style-editorial .entity-name { color: var(--ed-ink); }
#root.style-editorial .entity-dot { background: var(--ed-muted); }
#root.style-editorial .entity-tile.primary .entity-dot { background: var(--ed-accent); box-shadow: none; }
#root.style-editorial .proc-telemetry { color: var(--ed-muted); }
#root.style-editorial .proc-quote { border-top: 1.5px solid var(--ed-line); border-left: 7px solid var(--ed-accent); }
#root.style-editorial .quote-mark { color: var(--ed-accent); opacity: 0.25; }
#root.style-editorial .quote-body { font-family: var(--font-serif-zh); color: var(--ed-ink); }
#root.style-editorial .quote-attr { color: var(--ed-accent); }
#root.style-editorial .quote-rule { background: var(--ed-accent); }
#root.style-editorial .quote-role { color: var(--ed-muted); }

/* Dramatic Inverted Observatory Sky Flip for egg_punchline */
#root.style-editorial .egg-stage { color: var(--sky-ink); }
#root.style-editorial .egg-stamp {
  border-color: var(--ed-sub-kw); color: var(--ed-sub-kw);
  background: rgba(255,255,255,0.08); box-shadow: inset 0 0 0 2px rgba(255,255,255,0.16);
}
#root.style-editorial .egg-subtag { color: rgba(244,247,250,0.78); }
#root.style-editorial .egg-title { font-family: var(--font-serif-zh); color: var(--sky-ink); }
#root.style-editorial .egg-title .tk.hl { color: var(--ed-sub-kw); box-shadow: inset 0 -10px 0 rgba(255,143,171,0.26); }
#root.style-editorial .egg-src { color: rgba(244,247,250,0.65); }
#root.style-editorial .polaroid {
  background: var(--ed-panel); border-color: rgba(255,255,255,0.24);
  box-shadow: 0 28px 64px rgba(0,0,0,0.42);
}
#root.style-editorial .polaroid.text-only { border-left: 8px solid var(--ed-accent); }
#root.style-editorial .polaroid-kicker { color: var(--ed-accent); }
#root.style-editorial .polaroid-quote { font-family: var(--font-serif-zh); color: var(--ed-ink); }
#root.style-editorial .polaroid-quote .tk.hl { color: var(--ed-accent); box-shadow: inset 0 -11px 0 ${E.accent}2e; }
#root.style-editorial .polaroid-rule { background: var(--ed-line); }
#root.style-editorial .polaroid-cap { color: var(--ed-muted); }

/* Closing CTA + 「今日读数」 Telemetry Signature Card */
.ed-cta-stage { justify-content: center; gap: 24px; padding: 4px 0 8px; }
#root.style-editorial .cta-debate-card {
  position: relative; overflow: hidden;
  background: var(--ed-panel); border-color: var(--ed-line);
  box-shadow: 0 18px 44px rgba(26,20,23,0.08); backdrop-filter: none; padding: 30px 34px;
}
#root.style-editorial .ed-cta-stage.with-reading .cta-debate-card { padding: 26px 32px; }
#root.style-editorial .cta-pill { background: var(--ed-accent); color: #ffffff; font-size: 25px; padding: 7px 18px; }
#root.style-editorial .ed-cta-stage.with-reading .cta-question { margin-top: 16px; line-height: 1.32; }
#root.style-editorial .ed-cta-stage.with-reading .cta-options { margin-top: 20px; }
#root.style-editorial .cta-opt { background: var(--ed-paper); border-color: var(--ed-line); color: var(--ed-ink); font-size: 27px; padding: 14px 18px; }
#root.style-editorial .cta-opt.opt-a b { background: var(--ed-accent); color: #ffffff; }
#root.style-editorial .cta-opt.opt-b b { background: var(--ed-accent-soft); color: var(--ed-accent); }

.reading-card {
  border-radius: 24px; padding: 26px 32px; background: var(--ed-panel);
  border: 1.5px solid var(--ed-line); box-shadow: 0 14px 36px rgba(26,20,23,0.07);
  display: flex; flex-direction: column; gap: 16px;
}
.reading-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.reading-kicker { font-family: var(--font-mono); font-size: 22px; font-weight: 700; letter-spacing: 0.08em; color: var(--ed-accent); }
.reading-k {
  font-family: var(--font-mono); font-size: 22px; font-weight: 700; color: var(--ed-ink);
  padding: 5px 14px; border-radius: 999px; background: var(--ed-accent-soft); border: 1px solid var(--ed-line);
}
.reading-metric-row { display: flex; align-items: baseline; gap: 18px; }
.reading-ratio { font-size: 96px; line-height: 0.88; color: var(--ed-accent); }
.reading-cost-line { font-size: 27px; line-height: 1.4; color: var(--ed-muted); font-weight: 600; }
.reading-axis-wrap { display: flex; flex-direction: column; gap: 6px; }
.reading-now-row { position: relative; height: 28px; }
.reading-now-pill {
  position: absolute; top: 0; padding: 2px 12px; border-radius: 999px;
  background: var(--ed-accent); color: #ffffff; font-family: var(--font-mono); font-size: 18px; font-weight: 700; letter-spacing: 1px; white-space: nowrap;
}
.reading-axis-track { position: relative; height: 14px; border-radius: 999px; background: var(--ed-accent-soft); border: 1px solid var(--ed-line); overflow: visible; }
.reading-axis-fill { height: 100%; border-radius: 999px 0 0 999px; background: linear-gradient(90deg, ${E.accent}55, var(--ed-accent)); }
.reading-axis-needle { position: absolute; top: -5px; width: 4px; height: 24px; border-radius: 2px; background: var(--ed-ink); transform: translateX(-50%); }
.reading-axis-labels { display: flex; justify-content: space-between; font-family: var(--font-mono); font-size: 19px; color: var(--ed-muted); letter-spacing: 0.05em; }
.reading-tagline { font-family: var(--font-serif-zh); font-size: 32px; font-weight: 700; color: var(--ed-ink); line-height: 1.3; }

#root.style-editorial .ed-brand-bridge {
  flex-direction: row; align-items: center; gap: 24px; padding: 20px 28px;
  background: var(--ed-panel); border-color: var(--ed-line); box-shadow: 0 12px 30px rgba(26,20,23,0.06);
}
#root.style-editorial .ed-brand-bridge .cta-logo { width: 64px; height: 64px; border-radius: 16px; box-shadow: 0 6px 18px rgba(26,20,23,0.16); }
#root.style-editorial .ed-brand-bridge .cta-wordmark .brand-wordmark-text { font-size: 50px; color: var(--ed-ink); }
.ed-bridge-copy { display: flex; flex-direction: column; gap: 6px; min-width: 0; flex: 1; }
#root.style-editorial .cta-link-bar { font-size: 27px; color: var(--ed-muted); line-height: 1.35; }
#root.style-editorial .cta-link-bar b { color: var(--ed-accent); }
#root.style-editorial .cta-cadence { font-size: 22px; color: var(--ed-muted); opacity: 0.88; }

/* Track 4: High-Contrast Deep Archival Ink Subtitle Pill on Light Paper (> 7:1 Contrast!) */
#root.style-editorial .sub-pill {
  background: rgba(26, 20, 23, 0.90);
  border-color: rgba(255, 255, 255, 0.14);
  box-shadow: 0 14px 34px rgba(26, 20, 23, 0.24);
  color: #f4ecee;
}
#root.style-editorial .sub.on-paper .sub-pill {
  background: rgba(11, 22, 30, 0.92);
  border-color: rgba(255, 143, 171, 0.36);
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.45);
}
#root.style-editorial .sub .w { color: #f4ecee; opacity: 0.94; }
</style>
</head>
<body>
<div id="root"${isEditorial ? ' class="style-editorial"' : ""} data-composition-id="main" data-start="0" data-width="${VIDEO_SIZE.width}" data-height="${VIDEO_SIZE.height}" data-fps="${fps}" data-duration="${t(timing.duration)}">
  ${track0Nodes.join("\n  ")}
  <div class="scrim"></div>
  <div class="glow a"></div>
  <div class="glow b"></div>
  <svg class="orbital-bg" viewBox="0 0 600 600" aria-hidden="true">
    <circle cx="300" cy="300" r="270" fill="none" stroke="${C.brass}" stroke-width="1.5" stroke-dasharray="10 12"/>
    <circle cx="300" cy="300" r="195" fill="none" stroke="${C.heat}" stroke-width="2"/>
    <circle cx="300" cy="300" r="118" fill="none" stroke="${C.gold}" stroke-width="1"/>
    <line x1="80" y1="520" x2="520" y2="80" stroke="${C.heat}" stroke-width="2" stroke-opacity="0.6"/>
  </svg>
  <div class="dots"></div>
  <div class="grain"></div>
  <div id="egg-paper-plate"></div>

  <header class="chrome" id="chrome">
    <div class="chrome-row">
      <div class="brand-lock">
        ${inlineLogoSvg("brand-logo", "top")}
        ${BRAND_WORDMARK_INLINE}
        <span class="brand-sep"></span>
        <span class="brand-col"><i></i>${escapeHtml(isEditorial ? `${SITE.subject} 日报 · ${beijingWeekdayZh(spec.date)}` : WECHAT_COLUMN)}</span>
      </div>
      <div class="chrome-date">
        <span class="date-big num-display">${escapeHtml(month ?? "01")}.${escapeHtml(day ?? "01")}</span>
        <span class="vol-pill">VOL.${spec.issueNumber}</span>
      </div>
    </div>
    <div class="prog-bar">${chapters.map((ch) => `<div class="prog-seg" style="flex:${Math.max(0.5, ch.end - ch.start).toFixed(2)}"><b></b></div>`).join("")}</div>
    <div class="chapter-row">
      <div class="chapter-badge">${chapters.map((ch, idx) => `<span class="ch-tag${idx === 0 ? " is-first" : ""}"><span class="ch-idx num-display">${pad2(ch.index + 1)}/${pad2(ch.total)}</span><span class="ch-dot">·</span><span class="ch-name">${escapeHtml(ch.label)}</span></span>`).join("")}</div>
      <div class="chapter-pips" aria-hidden="true">${chapters.map(() => `<i class="ch-pip"></i>`).join("")}</div>
    </div>
  </header>

  ${beatNodes.join("\n  ")}
  ${subtitleNodes.join("\n  ")}
  ${mode === "preview" ? renderSafeZonePreviewOverlay(options.showSafeOverlay ?? true) : ""}
</div>
<script>
${mode === "preview" ? PREVIEW_GSAP_SHIM : ""}
const D = ${JSON.stringify(timelinePayload).replace(/</g, "\\u003c")};
const tl = gsap.timeline({ paused: true });

// Ambient camera & architectural drift across full episode duration
tl.fromTo(".glow.a", { x: 0, y: 0 }, { x: -160, y: 220, duration: D.duration, ease: "none" }, 0);
tl.fromTo(".glow.b", { x: 0, y: 0 }, { x: 180, y: -240, duration: D.duration, ease: "none" }, 0);
tl.fromTo(".orbital-bg", { rotation: 0 }, { rotation: 36, duration: D.duration, ease: "none" }, 0);

// Proportional segmented chapter progress bar + live chapter pill sync
D.chapters.forEach((ch, idx) => {
  const dur = Math.max(0.1, ch.end - ch.start);
  tl.fromTo(".prog-seg:nth-child(" + (idx + 1) + ") b", { scaleX: 0 }, { scaleX: 1, duration: dur, ease: "none" }, ch.start);
  const tagSel = ".ch-tag:nth-child(" + (idx + 1) + ")";
  const pipSel = ".ch-pip:nth-child(" + (idx + 1) + ")";
  if (idx === 0) {
    tl.fromTo(tagSel, { opacity: 1, y: 0 }, { opacity: 1, y: 0, duration: 0.01 }, 0);
  } else {
    tl.fromTo(tagSel, { opacity: 0, y: 6 }, { opacity: 1, y: 0, duration: 0.14, ease: "power2.out" }, ch.start);
  }
  if (idx < D.chapters.length - 1) {
    tl.to(tagSel, { opacity: 0, y: -6, duration: 0.12, ease: "power2.in" }, Math.max(ch.start + 0.14, ch.end - 0.12));
  }
  tl.fromTo(pipSel, { scaleX: 1, opacity: 0.45 }, { scaleX: 2.2, opacity: 1, backgroundColor: D.palette.chromeDateNormal, duration: 0.16, ease: "power2.out" }, ch.start);
  if (idx < D.chapters.length - 1) {
    tl.to(pipSel, { scaleX: 1, opacity: 0.72, duration: 0.14, ease: "power2.in" }, Math.max(ch.start + 0.16, ch.end - 0.14));
  }
});

const lastBeatIdx = D.beats.length - 1;
D.beats.forEach((b) => {
  const sel = "#beat-" + b.idx;
  const dur = Math.max(0.2, b.end - b.start);
  const spokenDur = Math.max(0.4, b.audioEnd - b.audioStart);

  // Track-0 Ken Burns for ambient images
  if (b.hasTrack0Image) {
    tl.fromTo("#bgi-" + b.idx + " img", { scale: 1.0 }, { scale: 1.09, duration: dur, ease: "none" }, b.start);
  }

  // Aesthetic mood flip for egg_punchline (Obsidian -> Warm Parchment, OR Morning Paper -> Deep Observatory Sky!)
  if (b.type === "egg_punchline") {
    const brandColNormal = D.visualStyle === "editorial_plate" ? D.palette.chromeDateNormal : D.palette.chromeNormal;
    tl.fromTo("#egg-paper-plate", { opacity: 0 }, { opacity: 1, duration: 0.18, ease: "power2.out" }, b.start);
    tl.fromTo("#chrome", { color: D.palette.chromeNormal }, { color: D.palette.chromeEgg, duration: 0.18, ease: "power2.out" }, b.start);
    tl.fromTo("#chrome .date-big", { color: D.palette.chromeDateNormal }, { color: D.palette.chromeDateEgg, duration: 0.18, ease: "power2.out" }, b.start);
    tl.fromTo("#chrome .brand-col", { color: brandColNormal }, { color: D.palette.chromeDateEgg, duration: 0.18, ease: "power2.out" }, b.start);
    tl.fromTo("#chrome .vol-pill", { color: D.palette.chromeVolNormal, backgroundColor: D.palette.chromeVolBgNormal, borderColor: D.palette.chromeVolBorderNormal }, { color: D.palette.chromeVolEgg, backgroundColor: D.palette.chromeVolBgEgg, borderColor: D.palette.chromeVolBorderEgg, duration: 0.18, ease: "power2.out" }, b.start);
    tl.fromTo("#chrome .prog-seg", { backgroundColor: D.palette.progBgNormal }, { backgroundColor: D.palette.progBgEgg, duration: 0.18, ease: "power2.out" }, b.start);
    tl.fromTo("#chrome .ch-tag", { color: D.palette.chromeDateNormal }, { color: D.palette.chromeDateEgg, duration: 0.18, ease: "power2.out" }, b.start);
    tl.fromTo("#chrome .ch-name", { color: D.palette.chromeNormal }, { color: D.palette.chromeEgg, duration: 0.18, ease: "power2.out" }, b.start);
    if (b.idx < lastBeatIdx) {
      tl.to("#egg-paper-plate", { opacity: 0, duration: 0.2, ease: "power2.in" }, b.end - 0.2);
      tl.to("#chrome", { color: D.palette.chromeNormal, duration: 0.2, ease: "power2.in" }, b.end - 0.2);
      tl.to("#chrome .date-big", { color: D.palette.chromeDateNormal, duration: 0.2, ease: "power2.in" }, b.end - 0.2);
      tl.to("#chrome .brand-col", { color: brandColNormal, duration: 0.2, ease: "power2.in" }, b.end - 0.2);
      tl.to("#chrome .vol-pill", { color: D.palette.chromeVolNormal, backgroundColor: D.palette.chromeVolBgNormal, borderColor: D.palette.chromeVolBorderNormal, duration: 0.2, ease: "power2.in" }, b.end - 0.2);
      tl.to("#chrome .prog-seg", { backgroundColor: D.palette.progBgNormal, duration: 0.2, ease: "power2.in" }, b.end - 0.2);
      tl.to("#chrome .ch-tag", { color: D.palette.chromeDateNormal, duration: 0.2, ease: "power2.in" }, b.end - 0.2);
      tl.to("#chrome .ch-name", { color: D.palette.chromeNormal, duration: 0.2, ease: "power2.in" }, b.end - 0.2);
    }
  }

  // Beat stage entrance & exit choreography (Frame 0 on beat 0 is immediately bold!)
  if (b.type === "rapid_card") {
    if (b.idx > 0) tl.fromTo(sel + " .rapid-card-shell", { x: 84, opacity: 0 }, { x: 0, opacity: 1, duration: 0.28, ease: "expo.out" }, b.start);
    else if (b.idx < lastBeatIdx) tl.set(sel + " .rapid-card-shell", { x: 0, opacity: 1 }, 0);
    if (b.idx < lastBeatIdx) tl.to(sel + " .rapid-card-shell", { x: -84, opacity: 0, duration: 0.22, ease: "power2.in" }, b.end - 0.22);
  } else if (b.idx > 0) {
    tl.fromTo(sel + " .stage", { y: 44, opacity: 0 }, { y: 0, opacity: 1, duration: 0.34, ease: "expo.out" }, b.start);
    if (b.idx < lastBeatIdx) tl.to(sel + " .stage", { y: -36, opacity: 0, duration: 0.22, ease: "power2.in" }, b.end - 0.22);
  } else if (b.idx < lastBeatIdx) {
    tl.fromTo(sel + " .stage", { y: 0, opacity: 1 }, { y: -44, opacity: 0, duration: 0.22, ease: "power2.in" }, b.end - 0.22);
  }

  // Per-template kinetic micro-choreography
  if (b.type === "cold_open_hook") {
    tl.fromTo(sel + " .hook-rule", { scaleX: 0.25 }, { scaleX: 1, duration: 0.45, ease: "expo.out" }, b.start + 0.05);
    tl.fromTo(sel + " .hook-title", { scale: 1 }, { scale: 1.03, duration: dur, ease: "none" }, b.start);
    tl.fromTo(sel + " .ed-plate-img", { scale: 1.0 }, { scale: 1.07, duration: dur, ease: "none" }, b.start);
  } else if (b.type === "hero_visual") {
    tl.fromTo(sel + " .beat-title .tk", { y: 18, opacity: 0 }, { y: 0, opacity: 1, duration: 0.28, ease: "power2.out", stagger: 0.018 }, b.start + 0.08);
    tl.fromTo(sel + " .art-img", { scale: 1.0 }, { scale: 1.08, duration: dur, ease: "none" }, b.start);
  } else if (b.type === "kpi_metric") {
    const valEl = document.querySelector(sel + " .kpi-value[data-count-raw]");
    if (valEl) {
      const raw = valEl.getAttribute("data-count-raw") || "";
      const match = raw.match(/^([^0-9.-]*)([0-9.,]+)(.*)$/);
      if (match) {
        const prefix = match[1] || "";
        const numStr = match[2] || "0";
        const suffix = match[3] || "";
        const target = parseFloat(numStr.replace(/,/g, ""));
        const dec = numStr.includes(".") ? numStr.split(".")[1].length : 0;
        const counter = { v: 0 };
        if (Number.isFinite(target)) {
          tl.fromTo(counter, { v: 0 }, {
            v: target, duration: 0.65, ease: "expo.out",
            onUpdate: () => {
              const formatted = dec > 0 ? counter.v.toFixed(dec) : Math.round(counter.v).toLocaleString("en-US");
              valEl.textContent = prefix + formatted + suffix;
            },
          }, b.start + 0.08);
        }
      }
    }
    tl.fromTo(sel + " .chart-line", { strokeDashoffset: 100 }, { strokeDashoffset: 0, duration: 0.72, ease: "power2.out" }, b.start + 0.14);
    tl.fromTo(sel + " .chart-bar", { scaleY: 0 }, { scaleY: 1, duration: 0.48, ease: "power3.out", stagger: 0.05 }, b.start + 0.12);
    tl.fromTo(sel + " .delta-pill", { scale: 0.75, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.36, ease: "back.out(2)" }, b.start + 0.24);
  } else if (b.type === "comparison_split") {
    tl.fromTo(sel + " .cmp-before", { y: 24, opacity: 0 }, { y: 0, opacity: 1, duration: 0.32, ease: "power3.out" }, b.start + 0.06);
    tl.fromTo(sel + " .cmp-arrow", { scale: 0.5, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.28, ease: "back.out(2.2)" }, b.start + 0.20);
    tl.fromTo(sel + " .cmp-after", { y: 30, opacity: 0 }, { y: 0, opacity: 1, duration: 0.36, ease: "expo.out" }, b.start + 0.30);
  } else if (b.type === "source_evidence") {
    tl.fromTo(sel + " .evidence-window", { y: 34, opacity: 0 }, { y: 0, opacity: 1, duration: 0.38, ease: "expo.out" }, b.start + 0.08);
    tl.fromTo(sel + " .focus-band", { scaleX: 0, opacity: 0 }, { scaleX: 1, opacity: 1, duration: 0.42, ease: "expo.out", transformOrigin: "0 50%" }, b.start + 0.35);
    tl.fromTo(sel + " .evidence-scan", { y: 0, opacity: 0.8 }, { y: 360, opacity: 0.15, duration: Math.min(2.6, dur * 0.75), ease: "sine.inOut" }, b.start + 0.25);
  } else if (b.type === "editorial_insight") {
    tl.fromTo(sel + " .insight-slab", { scale: 0.96, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.38, ease: "expo.out" }, b.start + 0.06);
    tl.fromTo(sel + " .insight-copy .tk", { y: 14, opacity: 0 }, { y: 0, opacity: 1, duration: 0.26, ease: "power2.out", stagger: 0.016 }, b.start + 0.14);
  } else if (b.type === "whats_next") {
    const items = document.querySelectorAll(sel + " .next-item");
    items.forEach((el, j) => {
      const at = b.audioStart + (j / Math.max(1, items.length)) * spokenDur * 0.68;
      tl.fromTo(el, { x: -34, opacity: 0 }, { x: 0, opacity: 1, duration: 0.36, ease: "expo.out" }, at);
    });
  } else if (b.type === "rapid_card") {
    tl.fromTo(sel + " .art-img", { scale: 1.0 }, { scale: 1.07, duration: dur, ease: "none" }, b.start);
    tl.fromTo(sel + " .rapid-punch", { y: 16, opacity: 0 }, { y: 0, opacity: 1, duration: 0.32, ease: "power3.out" }, b.start + 0.22);
  } else if (b.type === "egg_punchline") {
    tl.fromTo(sel + " .egg-stamp", { scale: 2.3, rotation: -16, opacity: 0 }, { scale: 1, rotation: -5, opacity: 1, duration: 0.42, ease: "back.out(2.2)" }, b.start + 0.04);
    tl.fromTo(sel + " .polaroid", { y: 36, rotation: 0, opacity: 0 }, { y: 0, rotation: 1.6, opacity: 1, duration: 0.48, ease: "back.out(1.6)" }, b.start + 0.24);
  } else if (b.type === "closing_cta") {
    tl.fromTo(sel + " .cta-debate-card", { y: 28, opacity: 0 }, { y: 0, opacity: 1, duration: 0.40, ease: "expo.out" }, b.start + 0.06);
    tl.fromTo(sel + " .cta-opt", { scale: 0.88, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.34, ease: "back.out(1.8)", stagger: 0.12 }, b.start + 0.32);
    tl.fromTo(sel + " .reading-card", { y: 26, opacity: 0 }, { y: 0, opacity: 1, duration: 0.42, ease: "expo.out" }, b.start + 0.20);
    tl.fromTo(sel + " .cta-brand-lockup", { y: 24, opacity: 0 }, { y: 0, opacity: 1, duration: 0.42, ease: "power3.out" }, b.start + 0.30);
  }
});

// Track 4: High-contrast 3-state broadcast subtitles (NO muddy 0.45 dim gray!)
D.subtitles.forEach((sub, k) => {
  const el = "#sub-" + k;
  const words = document.querySelectorAll(el + " .w");
  tl.fromTo(el + " .sub-pill", { y: 12, opacity: 0 }, { y: 0, opacity: 1, duration: 0.14, ease: "power2.out" }, sub.start);
  sub.words.forEach((w, j) => {
    const node = words[j];
    if (!node) return;
    if (w.hl) {
      tl.fromTo(node,
        { scale: 1, y: 0, color: D.palette.subUpcoming, backgroundColor: "rgba(0,0,0,0)", borderBottomColor: "rgba(0,0,0,0)" },
        { scale: 1.08, y: -3, color: D.palette.subKw, backgroundColor: D.palette.subKwBg, borderBottomColor: D.palette.subKw, duration: 0.14, ease: "back.out(2.4)" },
        w.at,
      );
      tl.to(node, { scale: 1, y: 0, color: D.palette.subKwSettled, duration: 0.14, ease: "power2.out" }, Math.max(w.at + 0.16, w.end));
    } else {
      tl.fromTo(node,
        { scale: 1, y: 0, color: D.palette.subUpcoming },
        { scale: 1.06, y: -2, color: D.palette.subActive, duration: 0.12, ease: "back.out(2.2)" },
        w.at,
      );
      tl.to(node, { scale: 1, y: 0, color: "#ffffff", duration: 0.12, ease: "power2.out" }, Math.max(w.at + 0.14, w.end));
    }
  });
});

window.__timelines = window.__timelines || {};
window.__timelines["main"] = tl;
const syncClipsGlobal = () => {
  const now = tl.time();
  document.querySelectorAll(".clip[data-start]").forEach((el) => {
    const s = Number(el.getAttribute("data-start") || 0);
    const d = Number(el.getAttribute("data-duration") || 0);
    const isSub = el.classList.contains("sub");
    el.style.visibility = now >= s && (isSub ? now < s + d : now < s + d + 0.02) ? "visible" : "hidden";
  });
};
window.__hfSeek = (sec) => {
  tl.pause();
  tl.seek(Math.max(0, Math.min(Number(sec) || 0, D.duration)));
  syncClipsGlobal();
};

if (D.mode === "preview") {
  // Interactive browser player bridge for Admin Storyboard Studio (iframe postMessage)
  tl.seek(0.01);
  const syncClips = syncClipsGlobal;
  syncClips();
  const emitState = () => {
    const now = tl.time();
    const bi = D.beats.findIndex((b) => now >= b.start && now < b.end);
    window.parent?.postMessage({
      type: "hf-preview-time",
      time: now,
      duration: D.duration,
      playing: !tl.paused(),
      beatIndex: bi >= 0 ? bi : Math.max(0, D.beats.length - 1),
    }, "*");
  };
  setInterval(() => { syncClips(); emitState(); }, 80);
  window.addEventListener("message", (ev) => {
    const msg = ev.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "play") tl.play();
    else if (msg.type === "pause") tl.pause();
    else if (msg.type === "seek" && typeof msg.time === "number") { tl.pause(); tl.seek(Math.max(0, Math.min(msg.time, D.duration))); syncClips(); }
    else if (msg.type === "setRate" && typeof msg.rate === "number") tl.timeScale(msg.rate);
    else if (msg.type === "setSafeOverlay") {
      const ov = document.getElementById("wx-safe-overlay");
      if (ov) ov.classList.toggle("visible", !!msg.visible);
    }
    emitState();
  });
}
</script>
</body>
</html>
`;
}

/**
 * Generates the dedicated High-CTR Magazine Cover composition (`cover.html` -> `cover-9x16.png` &
 * center-cropped `cover-3x4.png`). All essential visual & typographic elements live strictly inside
 * the Golden Core (`x: 64..1016, y: 350..1500`) so 9:16, 3:4, and 6:7 crops all frame cleanly.
 */
export function renderCoverHtml(spec: WechatVideoRenderSpec, options: CoverRenderOptions): string {
  if (options.aspect === "16:9") {
    return renderCover16x9Internal(spec, options);
  }
  const mode = options.mode ?? "render";
  const visualStyle = resolveVisualStyle(spec, options.visualStyle);
  const cropMode = options.cropMode ?? "9:16";
  const cover = spec.cover;
  const hlWords = cover.highlightWord ? [cover.highlightWord] : [];

  const headlineHtml = cover.headlineLines?.length === 2
    ? cover.headlineLines
        .map((line) => `<span class="cov-line">${renderWordSafeHtml(line, { highlightWords: hlWords })}</span>`)
        .join("")
    : renderWordSafeHtml(cover.hookHeadline, { highlightWords: hlWords });

  if (visualStyle === "editorial_plate") {
    const E = resolveEditorialPalette(spec);
    const [, month, day] = spec.date.split("-");
    const plateSrc = options.plateSrc ?? options.coverAsset?.src ?? spec.plate?.imageUrl ?? null;
    const hSize = fitFontSize(cover.hookHeadline, [[11, 102], [16, 90], [22, 80]], 70);
    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=${VIDEO_SIZE.width}, height=${VIDEO_SIZE.height}">
<title>${escapeHtml(WECHAT_COLUMN)} 封面 · ${escapeHtml(spec.date)}</title>
<style>
${fontFaceCss(options.fonts)}
:root {
  --ed-paper: ${E.paperBg};
  --ed-panel: ${E.panelBg};
  --ed-ink: ${E.ink};
  --ed-muted: ${E.inkMuted};
  --ed-accent: ${E.accent};
  --ed-accent-soft: ${E.accentSoft};
  --sky-dark: ${E.skyDark};
  --sky-ink: ${E.skyInk};
  --ed-line: ${E.line};
  --font-sans: "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  --font-serif-zh: "Editorial Serif SC", "Songti SC", "Noto Serif SC", "STSong", Georgia, serif;
  --font-num: "Big Shoulders Display", "Noto Sans SC", sans-serif;
  --font-mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--ed-paper); color: var(--ed-ink); font-family: var(--font-sans); -webkit-font-smoothing: antialiased; }
#root {
  position: relative; width: ${VIDEO_SIZE.width}px; height: ${VIDEO_SIZE.height}px; overflow: hidden;
  background: radial-gradient(circle at 86% 14%, ${E.accentSoft}aa 0%, transparent 48%),
              radial-gradient(circle at 12% 86%, ${E.accentSoft}66 0%, transparent 46%),
              var(--ed-paper);
}
.cov-grain { position: absolute; inset: 0; opacity: 0.02; pointer-events: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='180' height='180' filter='url(%23n)'/%3E%3C/svg%3E"); }
.num-display { font-family: var(--font-num); font-weight: 800; font-variant-numeric: tabular-nums; }
.tk { display: inline-block; }
.tk.hl { color: var(--ed-accent); box-shadow: inset 0 -16px 0 ${E.accent}30; border-radius: 5px; padding: 0 3px; }
.bleed-top, .bleed-bot {
  position: absolute; left: 64px; right: 64px; display: flex; align-items: center; justify-content: space-between;
  font-family: var(--font-mono); font-size: 21px; letter-spacing: 3px; color: var(--ed-muted); opacity: 0.65; z-index: 6;
}
.bleed-top { top: 112px; }
.bleed-bot { bottom: 96px; }
.golden-core { position: absolute; left: 64px; right: 64px; top: 354px; height: 1140px; z-index: 10; display: flex; flex-direction: column; }

/* Iconic Newsletter Top Plate Showcase with In-Plate e/acc Brand Lockup */
.ed-cov-plate {
  position: relative; width: 100%; height: 530px; border-radius: 28px; overflow: hidden;
  border: 1.5px solid var(--ed-line); background: var(--sky-dark);
  box-shadow: 0 26px 64px rgba(26, 20, 23, 0.14); flex-shrink: 0;
}
.ed-cov-img { width: 100%; height: 100%; object-fit: cover; object-position: 48% 42%; display: block; }
.ed-cov-scrim {
  position: absolute; inset: 0; pointer-events: none;
  background: radial-gradient(ellipse 54% 44% at 0% 0%, rgba(10,16,22,0.74) 0%, rgba(10,16,22,0.28) 55%, transparent 100%),
              linear-gradient(180deg, rgba(12,18,24,0.14) 0%, transparent 42%, rgba(12,18,24,0.18) 100%);
}
.ed-cov-brand { position: absolute; left: 30px; top: 26px; z-index: 4; display: flex; align-items: center; gap: 18px; color: #ffffff; }
.cov-logo { width: 60px; height: 60px; border-radius: 14px; box-shadow: 0 8px 22px rgba(0,0,0,0.44); }
${BRAND_WORDMARK_CSS}
.ed-cov-brand .brand-wordmark-text { font-size: 58px; color: #ffffff; filter: drop-shadow(0 2px 12px rgba(0,0,0,0.54)); }
.ed-cov-eyebrow {
  position: absolute; right: 26px; top: 28px; z-index: 4; padding: 10px 24px; border-radius: 999px;
  background: rgba(18, 44, 55, 0.84); border: 1px solid rgba(255,255,255,0.28);
  color: #f8fafc; font-size: 28px; font-weight: 700; letter-spacing: 2.5px;
}
.ed-cov-fallback {
  width: 100%; height: 100%; padding: 40px; display: flex; flex-direction: column; justify-content: flex-end;
  background: linear-gradient(145deg, var(--sky-dark) 0%, var(--ed-accent) 100%); color: var(--sky-ink);
}
.ed-cov-fallback b { font-size: 210px; line-height: 0.85; opacity: 0.24; }
.ed-cov-fallback span { font-family: var(--font-mono); font-size: 26px; letter-spacing: 3px; opacity: 0.85; }

/* Exact Email Monospace Metadata Ribbon */
.ed-cov-meta {
  margin-top: 38px; font-family: var(--font-mono); font-size: 28px; font-weight: 600;
  letter-spacing: 0.07em; color: var(--ed-accent);
}
/* Monumental Bold Chinese Serif Hook Headline */
.ed-cov-headline {
  margin: 24px 0 0; font-family: var(--font-serif-zh); font-weight: 900; line-height: 1.28;
  letter-spacing: 0.01em; color: var(--ed-ink); text-wrap: balance;
  flex: 1; display: flex; flex-direction: column; justify-content: center;
}
.cov-line { display: block; }
/* Clean Hairline Teaser Strip (mirroring email footer link) */
.ed-cov-teaser {
  margin-top: 24px; padding-top: 24px; border-top: 2px solid var(--ed-line);
  display: flex; align-items: center; justify-content: space-between; gap: 20px;
}
.ed-cov-teaser-text { font-size: 33px; font-weight: 600; color: var(--ed-muted); letter-spacing: 0.5px; }
.ed-cov-teaser-site { font-family: var(--font-mono); font-size: 27px; font-weight: 700; color: var(--ed-accent); white-space: nowrap; }

/* Preview-Only Crop Guides */
#crop-overlay { position: absolute; inset: 0; z-index: 50; pointer-events: none; display: none; }
#crop-overlay[data-crop="3:4"], #crop-overlay[data-crop="6:7"] { display: block; }
.crop-mask-top, .crop-mask-bot {
  position: absolute; left: 0; right: 0; background: rgba(21,42,56,0.72); display: flex; align-items: center; justify-content: center;
  font-family: var(--font-mono); font-size: 24px; font-weight: 700; color: #ffd6e0; letter-spacing: 2px;
}
#crop-overlay[data-crop="3:4"] .crop-mask-top { top: 0; height: ${COVER_3X4_CROP.y}px; border-bottom: 3px dashed var(--ed-accent); }
#crop-overlay[data-crop="3:4"] .crop-mask-bot { bottom: 0; height: ${COVER_3X4_CROP.y}px; border-top: 3px dashed var(--ed-accent); }
#crop-overlay[data-crop="6:7"] .crop-mask-top { top: 0; height: ${COVER_6X7_CROP.y}px; border-bottom: 3px dashed var(--ed-accent); }
#crop-overlay[data-crop="6:7"] .crop-mask-bot { bottom: 0; height: ${COVER_6X7_CROP.y}px; border-top: 3px dashed var(--ed-accent); }
.crop-feed-badge { position: absolute; left: 32px; padding: 8px 18px; border-radius: 10px; background: rgba(26,20,23,0.68); font-size: 26px; font-weight: 700; color: #ffffff; }
#crop-overlay[data-crop="3:4"] .crop-feed-badge { bottom: ${COVER_3X4_CROP.y + 26}px; }
#crop-overlay[data-crop="6:7"] .crop-feed-badge { bottom: ${COVER_6X7_CROP.y + 22}px; }
</style>
</head>
<body>
<div id="root" class="style-editorial" data-composition-id="cover" data-no-timeline data-start="0" data-width="${VIDEO_SIZE.width}" data-height="${VIDEO_SIZE.height}" data-fps="30" data-duration="0.034">
  <div class="cov-grain"></div>
  <div class="bleed-top"><span>DAILY AI EDITION</span><span>${escapeHtml(EDITION_TIMES.daily)} BEIJING</span></div>
  <main class="golden-core">
    <div class="ed-cov-plate">
      ${plateSrc
        ? `<img class="ed-cov-img" src="${escapeHtml(plateSrc)}" alt="">`
        : `<div class="ed-cov-fallback"><b class="num-display">${escapeHtml(month ?? "01")}.${escapeHtml(day ?? "01")}</b><span>${escapeHtml(spec.plate?.title || "DAILY OBSERVATORY PLATE")}</span></div>`}
      <div class="ed-cov-scrim"></div>
      <div class="ed-cov-brand">
        ${inlineLogoSvg("cov-logo", "cov-ed")}
        ${BRAND_WORDMARK_INLINE}
      </div>
      <span class="ed-cov-eyebrow">${escapeHtml(cover.eyebrow || "今日头条")}</span>
    </div>
    <div class="ed-cov-meta">${escapeHtml(editorialIssueKicker(spec.date, spec.issueNumber))}</div>
    <h1 class="ed-cov-headline" style="font-size:${hSize}px">${headlineHtml}</h1>
    <footer class="ed-cov-teaser">
      <span class="ed-cov-teaser-text">${escapeHtml(cover.teaserStrip)}</span>
      <span class="ed-cov-teaser-site">${escapeHtml(spec.site)} →</span>
    </footer>
  </main>
  <div class="bleed-bot"><span>${escapeHtml(spec.site.toUpperCase())}</span><span>ISSUE #${spec.issueNumber}</span></div>
  ${mode === "preview" ? `<div id="crop-overlay" data-crop="${escapeHtml(cropMode)}" aria-hidden="true">
    <div class="crop-mask-top">CROPPED IN FEED (${escapeHtml(cropMode)})</div>
    <div class="crop-feed-badge">♥ 1.2万 · 01:18</div>
    <div class="crop-mask-bot">CROPPED IN FEED (${escapeHtml(cropMode)})</div>
  </div>` : ""}
</div>
${mode === "preview" ? `<script>
window.addEventListener("message", (ev) => {
  const msg = ev.data;
  if (msg && msg.type === "setCropMode") {
    const el = document.getElementById("crop-overlay");
    if (el) el.setAttribute("data-crop", msg.cropMode || "9:16");
  }
});
</script>` : ""}
</body>
</html>
`;
  }

  const C = broadcastPalette(spec.theme);
  const [, month, day] = spec.date.split("-");
  const hSize = fitFontSize(cover.hookHeadline, [[11, 106], [16, 94], [22, 84]], 74);

  const leadBeat = spec.beats.find((b) => b.section === "lead") ?? spec.beats[0];
  const leadMetric = leadBeat?.metric;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=${VIDEO_SIZE.width}, height=${VIDEO_SIZE.height}">
<title>${escapeHtml(WECHAT_COLUMN)} 封面 · ${escapeHtml(spec.date)}</title>
<style>
${fontFaceCss(options.fonts)}
:root {
  --obsidian: ${C.obsidian};
  --glass: ${C.glass};
  --glass-border: ${C.glassBorder};
  --ink: ${C.ink};
  --dim: ${C.dim};
  --heat: ${C.heat};
  --gold: ${C.gold};
  --brass: ${C.brass};
  --font-sans: "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  --font-num: "Big Shoulders Display", "Noto Sans SC", sans-serif;
  --font-mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--obsidian); color: var(--ink); font-family: var(--font-sans); -webkit-font-smoothing: antialiased; }
#root { position: relative; width: ${VIDEO_SIZE.width}px; height: ${VIDEO_SIZE.height}px; overflow: hidden;
  background: radial-gradient(circle at 82% 22%, ${C.heat}34 0%, transparent 52%),
              radial-gradient(circle at 18% 82%, ${C.brass}26 0%, transparent 52%),
              var(--obsidian); }
.num-display { font-family: var(--font-num); font-weight: 800; font-variant-numeric: tabular-nums; }
.tk { display: inline-block; }
.tk.hl { color: var(--heat); text-shadow: 0 0 36px ${C.heat}66; box-shadow: inset 0 -12px 0 ${C.heat}48; border-radius: 5px; padding: 0 3px; }

/* Full-bleed atmospheric backdrop */
.cov-bg-art { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; opacity: 0.34; filter: blur(18px) saturate(1.15); transform: scale(1.08); }
.cov-scrim { position: absolute; inset: 0;
  background: linear-gradient(180deg, rgba(12,9,7,0.84) 0%, rgba(12,9,7,0.52) 34%, rgba(12,9,7,0.72) 68%, rgba(12,9,7,0.95) 100%); }
.cov-dots { position: absolute; inset: 0; background-image: radial-gradient(circle, rgba(255,245,230,0.065) 1.5px, transparent 1.5px); background-size: 46px 46px; }
.cov-orbital { position: absolute; right: -220px; top: 120px; width: 920px; height: 920px; opacity: 0.08; pointer-events: none; }

/* 9:16 outer bleed hairlines (decorative only; never critical content) */
.bleed-top, .bleed-bot { position: absolute; left: 64px; right: 64px; display: flex; align-items: center; justify-content: space-between;
  font-family: var(--font-mono); font-size: 22px; letter-spacing: 3px; color: var(--dim); opacity: 0.58; z-index: 6; }
.bleed-top { top: 112px; }
.bleed-bot { bottom: 96px; }

/* Golden Safe Core: x: 64..1016 (952px), y: 350..1500 (1150px) — 100% visible in 9:16, 3:4, AND 6:7 */
.golden-core { position: absolute; left: 64px; right: 64px; top: 354px; height: 1140px; z-index: 10; display: flex; flex-direction: column; }

.cov-masthead { display: flex; align-items: center; justify-content: space-between; padding-bottom: 22px; border-bottom: 2px solid rgba(217,164,65,0.42); }
.cov-brand { display: flex; align-items: center; gap: 16px; }
.cov-logo { width: 48px; height: 48px; border-radius: 12px; box-shadow: 0 6px 20px rgba(0,0,0,0.48); }
${BRAND_WORDMARK_CSS}
.cov-brand .brand-wordmark-text { font-size: 46px; color: var(--ink); }
.cov-divider { width: 2px; height: 30px; background: var(--brass); opacity: 0.6; }
.cov-column { font-size: 36px; font-weight: 700; letter-spacing: 4px; color: var(--ink); }
.cov-issue { display: flex; align-items: baseline; gap: 14px; }
.cov-date { font-size: 56px; line-height: 0.9; color: var(--gold); }
.cov-vol { font-family: var(--font-mono); font-size: 24px; font-weight: 700; padding: 5px 12px; border-radius: 8px;
  background: rgba(255,217,160,0.12); border: 1px solid rgba(255,217,160,0.28); color: var(--dim); }

/* Center Hero Visual Window (y ≈ 460..960) */
.cov-hero-win { position: relative; margin-top: 26px; height: 488px; border-radius: 28px; overflow: hidden;
  border: 1.5px solid rgba(255,217,160,0.28); box-shadow: 0 28px 72px rgba(0,0,0,0.62);
  background: radial-gradient(circle at 78% 24%, ${C.heat}38, transparent 58%), linear-gradient(145deg, #1b140e 0%, #0d0906 100%); }
.cov-hero-img { width: 100%; height: 100%; object-fit: cover; display: block; }
.cov-hero-vignette { position: absolute; inset: 0; background: linear-gradient(180deg, rgba(12,9,7,0.34) 0%, transparent 45%, rgba(12,9,7,0.52) 100%); }
.cov-eyebrow { position: absolute; left: 24px; top: 24px; z-index: 4; display: inline-flex; align-items: center; gap: 10px;
  padding: 10px 24px; border-radius: 14px; background: var(--heat); color: #120c08; font-size: 32px; font-weight: 700; letter-spacing: 3px;
  box-shadow: 0 10px 28px rgba(0,0,0,0.45); }

/* Zero-image Monumental Swiss Magazine Fallback inside Hero Window */
.cov-typo-poster { position: relative; width: 100%; height: 100%; padding: 36px 40px; display: flex; flex-direction: column; justify-content: flex-end; overflow: hidden; }
.cov-poster-rings { position: absolute; right: -40px; top: -40px; width: 460px; height: 460px; opacity: 0.52; }
.cov-poster-watermark { position: absolute; left: 32px; top: 68px; font-size: 236px; line-height: 0.85; color: var(--gold); opacity: 0.11; letter-spacing: 4px; }
.cov-poster-metric { position: relative; z-index: 3; display: flex; align-items: baseline; gap: 18px; }
.cov-poster-metric b { font-size: 164px; line-height: 0.9; color: var(--gold); text-shadow: 0 0 44px ${C.heat}66; }
.cov-poster-metric span { font-size: 36px; font-weight: 700; color: var(--ink); }
.cov-poster-sub { position: relative; z-index: 3; margin-top: 12px; font-family: var(--font-mono); font-size: 24px; letter-spacing: 3px; color: var(--brass); }

/* High-CTR Cover Hook Headline (y ≈ 988..1312) */
.cov-headline { margin: 34px 0 0; line-height: 1.22; font-weight: 700; letter-spacing: -0.02em; color: var(--ink); text-wrap: balance;
  text-shadow: 0 8px 30px rgba(0,0,0,0.62); flex: 1; display: flex; flex-direction: column; justify-content: center; }
.cov-line { display: block; }

/* Bottom Value Teaser Strip (y ≈ 1344..1460 — cleanly clears 6:7 bottom & feed overlays) */
.cov-teaser { margin-top: 22px; display: flex; align-items: center; justify-content: space-between; padding: 18px 26px; border-radius: 18px;
  background: rgba(255,217,160,0.09); border: 1px solid rgba(255,217,160,0.24); }
.cov-teaser-text { font-size: 34px; font-weight: 700; color: var(--gold); letter-spacing: 1.5px; }
.cov-teaser-site { font-family: var(--font-mono); font-size: 24px; color: var(--dim); }

/* Preview-Only Crop Guides (3:4 Profile/Feed & 6:7 Chat/Moments) */
#crop-overlay { position: absolute; inset: 0; z-index: 50; pointer-events: none; display: none; }
#crop-overlay[data-crop="3:4"], #crop-overlay[data-crop="6:7"] { display: block; }
.crop-mask-top, .crop-mask-bot { position: absolute; left: 0; right: 0; background: rgba(0,0,0,0.72); display: flex; align-items: center; justify-content: center;
  font-family: var(--font-mono); font-size: 24px; font-weight: 700; color: #ff8c7a; letter-spacing: 2px; }
#crop-overlay[data-crop="3:4"] .crop-mask-top { top: 0; height: ${COVER_3X4_CROP.y}px; border-bottom: 3px dashed #ffd9a0; }
#crop-overlay[data-crop="3:4"] .crop-mask-bot { bottom: 0; height: ${COVER_3X4_CROP.y}px; border-top: 3px dashed #ffd9a0; }
#crop-overlay[data-crop="6:7"] .crop-mask-top { top: 0; height: ${COVER_6X7_CROP.y}px; border-bottom: 3px dashed #ff6a1a; }
#crop-overlay[data-crop="6:7"] .crop-mask-bot { bottom: 0; height: ${COVER_6X7_CROP.y}px; border-top: 3px dashed #ff6a1a; }
.crop-feed-badge { position: absolute; left: 32px; padding: 8px 18px; border-radius: 10px; background: rgba(0,0,0,0.58);
  font-size: 26px; font-weight: 700; color: rgba(255,255,255,0.88); }
#crop-overlay[data-crop="3:4"] .crop-feed-badge { bottom: ${COVER_3X4_CROP.y + 26}px; }
#crop-overlay[data-crop="6:7"] .crop-feed-badge { bottom: ${COVER_6X7_CROP.y + 22}px; }
</style>
</head>
<body>
<div id="root" data-composition-id="cover" data-no-timeline data-start="0" data-width="${VIDEO_SIZE.width}" data-height="${VIDEO_SIZE.height}" data-fps="30" data-duration="0.034">
  ${options.coverAsset?.src ? `<img class="cov-bg-art" src="${escapeHtml(options.coverAsset.src)}" alt="" aria-hidden="true">` : ""}
  <div class="cov-scrim"></div>
  <div class="cov-dots"></div>
  <svg class="cov-orbital" viewBox="0 0 600 600" aria-hidden="true">
    <circle cx="300" cy="300" r="265" fill="none" stroke="${C.brass}" stroke-width="2" stroke-dasharray="10 12"/>
    <circle cx="300" cy="300" r="185" fill="none" stroke="${C.heat}" stroke-width="2.5"/>
    <line x1="70" y1="530" x2="530" y2="70" stroke="${C.gold}" stroke-width="2.5"/>
  </svg>

  <div class="bleed-top"><span>DAILY AI INTELLIGENCE</span><span>${escapeHtml(EDITION_TIMES.daily)} BEIJING</span></div>

  <main class="golden-core">
    <header class="cov-masthead">
      <div class="cov-brand">
        ${inlineLogoSvg("cov-logo", "cov")}
        ${BRAND_WORDMARK_INLINE}
        <span class="cov-divider"></span>
        <span class="cov-column">${escapeHtml(WECHAT_COLUMN)}</span>
      </div>
      <div class="cov-issue">
        <span class="cov-date num-display">${escapeHtml(month ?? "01")}.${escapeHtml(day ?? "01")}</span>
        <span class="cov-vol">NO.${spec.issueNumber}</span>
      </div>
    </header>

    <div class="cov-hero-win">
      <span class="cov-eyebrow">${escapeHtml(cover.eyebrow || "今日头条")}</span>
      ${options.coverAsset?.src
        ? `<img class="cov-hero-img" src="${escapeHtml(options.coverAsset.src)}" alt=""><div class="cov-hero-vignette"></div>`
        : `<div class="cov-typo-poster">
            <svg class="cov-poster-rings" viewBox="0 0 400 400" aria-hidden="true">
              <circle cx="200" cy="200" r="170" fill="none" stroke="${C.brass}" stroke-width="2" stroke-dasharray="8 10" stroke-opacity="0.45"/>
              <circle cx="200" cy="200" r="120" fill="none" stroke="${C.heat}" stroke-width="4" stroke-opacity="0.72"/>
              <circle cx="200" cy="200" r="68" fill="#050403" stroke="${C.gold}" stroke-width="2" stroke-opacity="0.45"/>
              <line x1="58" y1="342" x2="342" y2="58" stroke="${C.heat}" stroke-width="10" stroke-linecap="round"/>
            </svg>
            <div class="cov-poster-watermark num-display">${escapeHtml(month ?? "01")}.${escapeHtml(day ?? "01")}</div>
            <div class="cov-poster-metric">
              <b class="num-display">${escapeHtml(leadMetric?.value || `NO.${spec.issueNumber}`)}</b>
              <span>${escapeHtml(leadMetric?.label || spec.episodeThesis.slice(0, 18))}</span>
            </div>
            <div class="cov-poster-sub">E/ACC · DAILY BRIEFING · ${escapeHtml(spec.date)}</div>
          </div>`}
    </div>

    <h1 class="cov-headline" style="font-size:${hSize}px">${headlineHtml}</h1>

    <footer class="cov-teaser">
      <span class="cov-teaser-text">${escapeHtml(cover.teaserStrip)}</span>
      <span class="cov-teaser-site">${escapeHtml(spec.site)}</span>
    </footer>
  </main>

  <div class="bleed-bot"><span>${escapeHtml(spec.site.toUpperCase())}</span><span>ISSUE #${spec.issueNumber}</span></div>

  ${mode === "preview" ? `<div id="crop-overlay" data-crop="${escapeHtml(cropMode)}" aria-hidden="true">
    <div class="crop-mask-top">CROPPED IN FEED (${escapeHtml(cropMode)})</div>
    <div class="crop-feed-badge">♥ 1.2万 · 01:18</div>
    <div class="crop-mask-bot">CROPPED IN FEED (${escapeHtml(cropMode)})</div>
  </div>` : ""}
</div>
${mode === "preview" ? `<script>
window.addEventListener("message", (ev) => {
  const msg = ev.data;
  if (msg && msg.type === "setCropMode") {
    const el = document.getElementById("crop-overlay");
    if (el) el.setAttribute("data-crop", msg.cropMode || "9:16");
  }
});
</script>` : ""}
</body>
</html>
`;
}

// ══════════════════════════════════════════════════════════════════════════════
// NATIVE 16:9 (1920×1080) LANDSCAPE BROADCAST COMPOSITION & THUMBNAIL COVER
// True editorial split-pane broadcast (YouTube / Bilibili / X) — NOT pillarboxed!
// ══════════════════════════════════════════════════════════════════════════════

function resolveLandscapeImage(
  beat: StoryboardBeat,
  asset: ResolvedVisualAsset | null | undefined,
  story: StoryRefAsset | undefined,
  plateSrc: string | null,
  spec: WechatVideoRenderSpec,
): { src: string; isDocumentOrChart: boolean; credit: string | null; isPlate: boolean } | null {
  if (asset?.kind === "image" && asset.src) {
    return {
      src: asset.src,
      isDocumentOrChart: !!asset.isDocumentOrChart,
      credit: asset.credit || story?.sourceName || null,
      isPlate: false,
    };
  }
  if (typeof beat.sourceImageUrl === "string" && beat.sourceImageUrl.trim()) {
    return {
      src: beat.sourceImageUrl.trim(),
      isDocumentOrChart: beat.type === "source_evidence",
      credit: story?.sourceName || beat.sourceEvidence?.sourceName || null,
      isPlate: false,
    };
  }
  const storyImg = story?.sourceMedia?.find((m) => m.kind === "image" && m.url);
  if (storyImg) {
    return {
      src: storyImg.url,
      isDocumentOrChart: beat.type === "source_evidence",
      credit: story?.sourceName || null,
      isPlate: false,
    };
  }
  if (plateSrc) {
    return {
      src: plateSrc,
      isDocumentOrChart: false,
      credit: spec.plate?.title || `DAILY PLATE · ${spec.date}`,
      isPlate: true,
    };
  }
  return null;
}

function renderLandscapeRightVisual(
  beat: StoryboardBeat,
  asset: ResolvedVisualAsset | null | undefined,
  story: StoryRefAsset | undefined,
  plateSrc: string | null,
  spec: WechatVideoRenderSpec,
  mm: string,
  dd: string,
): string {
  if (asset?.kind === "video") {
    return `<div class="ls-right-col">
      <div class="ls-aperture">
        <span class="corner tl"></span><span class="corner tr"></span><span class="corner bl"></span><span class="corner br"></span>
        <div class="aperture-pill"><i></i>LIVE VISUAL · ${escapeHtml(story?.section || beat.kicker)}</div>
        ${beat.subline ? `<div class="ls-aperture-cap">${renderWordSafeHtml(beat.subline, { highlightWords: beat.highlightKeywords })}</div>` : ""}
      </div>
    </div>`;
  }

  const resolved = resolveLandscapeImage(beat, asset, story, plateSrc, spec);
  if (resolved && !resolved.isPlate && resolved.isDocumentOrChart) {
    return `<div class="ls-right-col">${renderSourceEvidenceMockup(beat, { kind: "image", src: resolved.src, isDocumentOrChart: true, credit: resolved.credit }, story, false)}</div>`;
  }
  if (resolved) {
    const tagText = resolved.isPlate
      ? (story?.section || beat.kicker || "DAILY EDITION")
      : (story?.firstParty ? "一手现场图" : (story?.sourceName || "原图实拍"));
    return `<div class="ls-right-col">
      <div class="ls-media-frame${resolved.isPlate ? " is-plate" : ""}">
        <img class="ls-media-img" src="${escapeHtml(resolved.src)}" alt="">
        <div class="ls-media-scrim"></div>
        <span class="ls-media-tag">${escapeHtml(tagText)}</span>
        ${resolved.credit ? `<span class="ls-media-credit">${resolved.isPlate ? "" : "图源 · "}${escapeHtml(resolved.credit)}</span>` : ""}
      </div>
    </div>`;
  }

  // Zero-plate fallback: architectural procedural frame
  return `<div class="ls-right-col">
    <div class="ls-media-fallback">
      <div class="ls-fb-date num-display">${escapeHtml(mm)}.${escapeHtml(dd)}</div>
      <div class="ls-fb-sub">${escapeHtml(spec.plate?.title || `${SITE.name.toUpperCase()} · DAILY OBSERVATORY`)}</div>
    </div>
  </div>`;
}

function renderLandscapeBeatMarkup(
  beat: StoryboardBeat,
  beatIndex: number,
  spec: WechatVideoRenderSpec,
  asset: ResolvedVisualAsset | null | undefined,
  story: StoryRefAsset | undefined,
  meta: {
    leadStep?: string;
    rapidIndex?: number;
    rapidTotal?: number;
    visualStyle: VideoVisualStyle;
    plateSrc: string | null;
  },
): string {
  const isEditorial = meta.visualStyle === "editorial_plate";
  const [, mm = "01", dd = "01"] = spec.date.split("-");

  if (beat.type === "cold_open_hook") {
    const headline = beat.headline || spec.cover.hookHeadline || spec.episodeThesis;
    const hSize = fitFontSize(headline, [[14, 86], [22, 76], [30, 66]], 56);
    const rapidCount = spec.beats.filter((b) => b.type === "rapid_card").length;
    const hasEgg = spec.beats.some((b) => b.type === "egg_punchline");
    const teaser = [
      spec.archetype === "thematic_clash" ? "双题深度对撞" : "深度头条拆解",
      rapidCount > 0 ? `${rapidCount} 条高能快讯` : "",
      hasEgg ? "文末彩蛋" : "",
    ].filter(Boolean).join(" · ");
    const hookStat = fallbackMetricFromBeat(beat, story);
    const showStat = /\d/.test(hookStat.value);
    const bgImg = asset?.kind === "video" ? null : (meta.plateSrc || (asset?.kind === "image" ? asset.src : null));

    return `<div class="ls-stage ls-hook-full">
      <div class="ls-hook-canvas${asset?.kind === "video" ? " video-cutout" : ""}">
        ${bgImg ? `<img class="ls-hook-bg" src="${escapeHtml(bgImg)}" alt="">` : (asset?.kind === "video" ? "" : `<div class="ls-hook-fallback"></div>`)}
        <div class="ls-hook-scrim"></div>
        <div class="ls-hook-body">
          <div class="ls-hook-pills">
            <span class="ls-hook-pill">${escapeHtml(beat.kicker || "今日头条")}</span>
            ${showStat ? `<span class="ls-hook-stat num-display">${escapeHtml(hookStat.value)}</span>` : ""}
          </div>
          <div class="ls-hook-kicker">${escapeHtml(editorialIssueKicker(spec.date, spec.issueNumber))}</div>
          <h1 class="ls-hook-title" style="font-size:${hSize}px">${renderWordSafeHtml(headline, { highlightWords: beat.highlightKeywords })}</h1>
          ${beat.subline ? `<p class="ls-hook-sub">${renderWordSafeHtml(beat.subline, { highlightWords: beat.highlightKeywords })}</p>` : ""}
          <div class="ls-hook-foot">
            <span>${escapeHtml(teaser)}</span>
            <span class="ls-hook-site">${escapeHtml(spec.site)} →</span>
          </div>
        </div>
      </div>
    </div>`;
  }

  if (beat.type === "egg_punchline") {
    const headline = beat.headline || story?.title || beat.kicker;
    const hSize = fitFontSize(headline, [[18, 60], [30, 50]], 42);
    const rawEggSubtag = beat.kicker?.trim() ?? "";
    const eggSubtag = !rawEggSubtag || rawEggSubtag === "今日彩蛋" || rawEggSubtag === "彩蛋" ? "今日 AI 迷惑行为" : rawEggSubtag;
    return `<div class="ls-stage ls-egg-split">
      <div class="ls-egg-left">
        <div class="egg-header">
          <span class="egg-stamp">今日彩蛋</span>
          <span class="egg-subtag">${escapeHtml(eggSubtag)}</span>
        </div>
        <h2 class="egg-title ls-egg-h2" style="font-size:${hSize}px">${renderWordSafeHtml(headline, { highlightWords: beat.highlightKeywords })}</h2>
        <div class="egg-src">${escapeHtml(story?.sourceName || "今日奇闻")}</div>
      </div>
      <div class="ls-egg-right">
        ${asset?.kind === "image"
          ? `<div class="polaroid ls-polaroid"><img src="${escapeHtml(asset.src)}" alt="">${beat.subline ? `<div class="polaroid-cap">${escapeHtml(beat.subline)}</div>` : ""}</div>`
          : `<div class="polaroid text-only ls-polaroid">
              <div class="polaroid-kicker"><span>“</span>REALITY CHECK · 今日反差</div>
              <div class="polaroid-quote ls-polaroid-quote">${renderWordSafeHtml(beat.subline || beat.narrationDisplay, { highlightWords: beat.highlightKeywords })}</div>
              <div class="polaroid-foot">
                <span class="polaroid-rule"></span>
                <span class="polaroid-cap">E/ACC · DAILY ODDITY</span>
              </div>
            </div>`}
      </div>
    </div>`;
  }

  if (beat.type === "closing_cta") {
    const question = beat.cta?.question || spec.publishing.debateQuestion || "你最关注今天哪一条？评论区聊聊";
    const opts = beat.cta?.options;
    const siteLabel = beat.cta?.siteLabel || spec.site;
    const rawNote = beat.cta?.footerNote?.trim() ?? "";
    const bridgeCadence = !rawNote || /完整早报|壁纸|邮件订阅/.test(rawNote)
      ? `每日 ${EDITION_TIMES.daily} 同步 · 邮件 / 公众号 / 网页版`
      : rawNote;
    const qSize = fitFontSize(question, [[18, 48], [30, 42]], 36);
    const reading: VideoReadingTelemetry = spec.reading ?? {
      kardashev: null,
      costRatio: null,
      costReference: null,
      halvingMonths: null,
      epochLabel: "智能体时代",
      epochProgress: 0.9,
      tagline: "降临不是一个日期，而是一条曲线。",
    };

    return `<div class="ls-stage ls-closing-split">
      <div class="ls-closing-left">
        <div class="cta-debate-card ls-debate">
          <div class="cta-pill"><span>●</span>今日一问 · 评论区聊聊</div>
          <h2 class="cta-question ls-cta-q" style="font-size:${qSize}px">${renderWordSafeHtml(question, { highlightWords: beat.highlightKeywords })}</h2>
          ${opts?.length === 2 ? `<div class="cta-options ls-cta-opts">
            <span class="cta-opt opt-a"><b>A</b>${escapeHtml(opts[0])}</span>
            <span class="cta-opt opt-b"><b>B</b>${escapeHtml(opts[1])}</span>
          </div>` : ""}
        </div>
        <div class="cta-brand-lockup ed-brand-bridge ls-bridge">
          <div class="cta-logo-wrap">
            ${inlineLogoSvg("cta-logo", "ls-cta")}
            <div class="cta-wordmark">${BRAND_WORDMARK_INLINE}</div>
          </div>
          <div class="ed-bridge-copy">
            <div class="cta-link-bar">${isEditorial ? `完整早报 &amp; 同款每日 4K 壁纸 → <b>${escapeHtml(siteLabel)} 邮件订阅</b>` : `完整早报与原文出处 → <b>${escapeHtml(siteLabel)}</b>`}</div>
            <div class="cta-cadence">${escapeHtml(bridgeCadence)}</div>
          </div>
        </div>
      </div>
      <div class="ls-closing-right">
        ${meta.plateSrc ? `<div class="ls-closing-plate">
          <img src="${escapeHtml(meta.plateSrc)}" alt="">
          <span>${escapeHtml(spec.plate?.title || `DAILY 4K PLATE · ${spec.date}`)}</span>
        </div>` : ""}
        ${renderReadingTelemetryCard(reading)}
      </div>
    </div>`;
  }

  // Standard 16:9 Editorial Split-Pane (Left ~46% Editorial Card | Right ~54% Framed Hero Visual / 4K Daily Plate)
  const rightPane = renderLandscapeRightVisual(beat, asset, story, meta.plateSrc, spec, mm, dd);
  let leftBody = "";

  switch (beat.type) {
    case "hero_visual": {
      const headline = beat.headline || story?.title || beat.kicker;
      const hSize = fitFontSize(headline, [[18, 56], [30, 48]], 42);
      const entities = fallbackEntitiesFromBeat(beat, story).slice(0, 3);
      leftBody = `${renderBeatHeader(beat, story, meta.leadStep)}
        <h2 class="ls-title" style="font-size:${hSize}px">${renderWordSafeHtml(headline, { highlightWords: beat.highlightKeywords })}</h2>
        <div class="ls-card ls-hero-thesis">
          <div class="dossier-kicker">${escapeHtml(story?.section || beat.kicker || "KEY STORY")} · ${escapeHtml(story?.sourceName || SITE.name)}</div>
          <p class="ls-body-copy">${renderWordSafeHtml(beat.subline || beat.narrationDisplay, { highlightWords: beat.highlightKeywords })}</p>
          <div class="ls-entity-pills">${entities.map((e) => `<span class="ls-epill${e.highlight ? " primary" : ""}">${escapeHtml(e.name)}</span>`).join("")}</div>
        </div>`;
      break;
    }

    case "kpi_metric": {
      const m = fallbackMetricFromBeat(beat, story);
      const valSize = fitFontSize(m.value, [[4, 152], [7, 126], [10, 102]], 84);
      const sentiment = m.sentiment ?? "neutral";
      const isNumeric = /^[$¥€£+-]?\d/.test(m.value.trim());
      const labelText = m.label.trim() === (beat.kicker ?? "").trim() && beat.narrationDisplay ? beat.narrationDisplay : m.label;
      leftBody = `${renderBeatHeader(beat, story, meta.leadStep)}
        ${beat.headline ? `<h2 class="ls-title compact">${renderWordSafeHtml(beat.headline, { highlightWords: beat.highlightKeywords })}</h2>` : ""}
        <div class="kpi-panel ls-kpi-panel mood-${sentiment}">
          <div class="kpi-top-row">
            <span class="kpi-kicker">${escapeHtml(beat.kicker || "KEY METRIC")}</span>
            ${m.delta ? `<span class="delta-pill ${sentiment}">${escapeHtml(m.delta)}</span>` : ""}
          </div>
          <div class="kpi-hero-row">
            <span class="kpi-value num-display" style="font-size:${valSize}px"${isNumeric ? ` data-count-raw="${escapeHtml(m.value)}"` : ""}>${escapeHtml(m.value)}</span>
            ${m.unit ? `<span class="kpi-unit ls-kpi-unit">${escapeHtml(m.unit)}</span>` : ""}
          </div>
          <div class="kpi-label ls-kpi-label">${renderWordSafeHtml(labelText, { highlightWords: beat.highlightKeywords })}</div>
          ${renderMetricSvg(m.series, sentiment)}
          ${beat.subline ? `<div class="kpi-note ls-kpi-note">${renderWordSafeHtml(beat.subline, { highlightWords: beat.highlightKeywords })}</div>` : ""}
        </div>`;
      break;
    }

    case "comparison_split": {
      const cmp = fallbackComparisonFromBeat(beat);
      leftBody = `${renderBeatHeader(beat, story, meta.leadStep)}
        ${beat.headline ? `<h2 class="ls-title compact">${renderWordSafeHtml(beat.headline, { highlightWords: beat.highlightKeywords })}</h2>` : ""}
        <div class="cmp-stack ls-cmp-stack">
          <div class="cmp-card cmp-before ls-cmp-card">
            <div class="cmp-tag">${escapeHtml(cmp.beforeLabel)}</div>
            <div class="cmp-text ls-cmp-text">${renderWordSafeHtml(cmp.beforeText)}</div>
          </div>
          <div class="cmp-arrow" aria-hidden="true">
            <svg viewBox="0 0 48 48" width="36" height="36">
              <circle cx="24" cy="24" r="22" fill="rgba(255,106,26,0.16)" stroke="var(--heat)" stroke-width="2"/>
              <path d="M24 14v20m0 0l-8-8m8 8l8-8" fill="none" stroke="var(--gold)" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </div>
          <div class="cmp-card cmp-after ls-cmp-card">
            <div class="cmp-tag hot">${escapeHtml(cmp.afterLabel)}</div>
            <div class="cmp-text ls-cmp-text">${renderWordSafeHtml(cmp.afterText, { highlightWords: beat.highlightKeywords })}</div>
            ${cmp.verdict ? `<div class="cmp-verdict">${escapeHtml(cmp.verdict)}</div>` : ""}
          </div>
        </div>`;
      break;
    }

    case "source_evidence": {
      const headline = beat.headline || story?.title || beat.kicker;
      const ev = beat.sourceEvidence;
      const domain = ev?.domain || (story?.sourceUrl ? (() => { try { return new URL(story.sourceUrl).hostname.replace(/^www\./, ""); } catch { return story.sourceName; } })() : story?.sourceName || "source");
      const isFirst = ev?.firstParty ?? story?.firstParty ?? false;
      const others = ev?.otherSources ?? story?.otherSources ?? 0;
      const rawExcerpt = ev?.highlightExcerpt?.trim() || beat.subline?.trim() || "";
      const excerpt = rawExcerpt && rawExcerpt !== beat.headline?.trim() ? rawExcerpt : beat.narrationDisplay;
      leftBody = `${renderBeatHeader(beat, story, meta.leadStep)}
        <h2 class="ls-title compact">${renderWordSafeHtml(headline, { highlightWords: beat.highlightKeywords })}</h2>
        <div class="evidence-window dossier ls-dossier">
          <div class="evidence-chrome">
            <span class="win-dots"><i></i><i></i><i></i></span>
            <span class="win-domain">${escapeHtml(domain)}</span>
            <span class="win-badge">${isFirst ? "一手信源" : "信源核验"}${others > 0 ? ` · +${others}家` : ""}</span>
          </div>
          <div class="dossier-body ls-dossier-body">
            <div class="dossier-kicker">VERIFIED DISPATCH · ${escapeHtml(ev?.sourceName || story?.sourceName || SITE.name)}</div>
            <div class="dossier-excerpt ls-dossier-excerpt">${renderWordSafeHtml(excerpt, { highlightWords: beat.highlightKeywords })}</div>
            <div class="dossier-lines" aria-hidden="true"><span></span><span></span><span class="short"></span></div>
          </div>
        </div>`;
      break;
    }

    case "editorial_insight": {
      const q = fallbackQuoteFromBeat(beat, story);
      const qSize = fitFontSize(q.text, [[24, 46], [42, 40], [60, 35]], 32);
      leftBody = `${renderBeatHeader(beat, story, meta.leadStep)}
        <div class="insight-slab ls-insight-slab">
          <div class="insight-kicker"><span class="rule"></span>${escapeHtml(SITE.name)} 洞察 · ${escapeHtml(beat.kicker || "WHY IT MATTERS")}</div>
          <div class="insight-quote-mark" aria-hidden="true">“</div>
          <blockquote class="insight-copy" style="font-size:${qSize}px">${renderWordSafeHtml(q.text, { highlightWords: beat.highlightKeywords })}</blockquote>
          <div class="insight-foot">
            <span class="insight-attr">${escapeHtml(q.attribution)}</span>
            ${q.role ? `<span class="insight-role">· ${escapeHtml(q.role)}</span>` : ""}
          </div>
        </div>`;
      break;
    }

    case "whats_next": {
      const items = (beat.bullets?.length ? beat.bullets : [beat.subline || beat.narrationDisplay]).slice(0, 3);
      leftBody = `${renderBeatHeader(beat, story, meta.leadStep)}
        ${beat.headline ? `<h2 class="ls-title compact">${renderWordSafeHtml(beat.headline, { highlightWords: beat.highlightKeywords })}</h2>` : ""}
        <ol class="next-list ls-next-list">
          ${items.map((item, idx) => `<li class="next-item ls-next-item">
            <span class="next-num num-display">${pad2(idx + 1)}</span>
            <span class="next-text ls-next-text">${renderWordSafeHtml(item, { highlightWords: beat.highlightKeywords })}</span>
          </li>`).join("")}
        </ol>`;
      break;
    }

    case "rapid_card": {
      const rIdx = meta.rapidIndex ?? 0;
      const rTotal = Math.max(1, meta.rapidTotal ?? 1);
      const headline = beat.headline || story?.title || beat.kicker;
      const hSize = fitFontSize(headline, [[18, 48], [28, 42]], 36);
      const subline = beat.subline?.trim() ?? "";
      const fallbackKind = beat.visualIntent.fallbackGraphic || "stat_poster";
      leftBody = `<div class="rapid-bar">
          <span class="role-badge">快讯</span>
          <span class="rapid-counter num-display">${pad2(rIdx + 1)}<em>/${pad2(rTotal)}</em></span>
          <div class="rapid-dots">${Array.from({ length: rTotal }, (_, j) => `<i class="${j < rIdx ? "done" : j === rIdx ? "active" : ""}"></i>`).join("")}</div>
        </div>
        <div class="ls-rapid-stack">
          <div class="rapid-body ls-rapid-body">
            <div class="rapid-watermark num-display" aria-hidden="true">${pad2(rIdx + 1)}</div>
            <div class="rapid-meta">
              ${story?.section ? `<span class="cat-chip">${escapeHtml(story.section)}</span>` : ""}
              <span class="src-tag">${escapeHtml(story?.sourceName || beat.kicker)}</span>
            </div>
            <h2 class="rapid-title ls-rapid-title" style="font-size:${hSize}px">${renderWordSafeHtml(headline, { highlightWords: beat.highlightKeywords })}</h2>
            ${subline ? `<div class="rapid-punch ls-rapid-punch"><span class="punch-bar"></span><span class="punch-text">${renderWordSafeHtml(subline, { highlightWords: beat.highlightKeywords })}</span></div>` : ""}
          </div>
          <div class="ls-rapid-signal">${renderZeroImageGraphic(fallbackKind, beat, story, true)}</div>
        </div>`;
      break;
    }

    default:
      leftBody = `<div data-beat-fallback="${beatIndex}"></div>`;
  }

  return `<div class="ls-stage ls-split">
    <div class="ls-left-col">${leftBody}</div>
    ${rightPane}
  </div>`;
}

function renderVideoComposition16x9Internal(
  spec: WechatVideoRenderSpec,
  timing: VideoCutTiming,
  options: VideoCompositionOptions,
): string {
  const mode = options.mode ?? "render";
  const visualStyle = resolveVisualStyle(spec, options.visualStyle);
  const isEditorial = visualStyle === "editorial_plate";
  const fps = options.fps ?? 30;
  const C = broadcastPalette(spec.theme);
  const E = resolveEditorialPalette(spec);
  const plateSrc = options.plateSrc ?? options.coverAsset?.src ?? spec.plate?.imageUrl ?? null;
  const edSubActive = E.mood === "cool" ? "#bae6fd" : "#ffd6e0";
  const edSubKw = E.mood === "cool" ? "#7dd3fc" : "#ff8fab";
  const edSubKwBg = E.mood === "cool" ? "rgba(125,211,252,0.22)" : "rgba(255,143,171,0.22)";
  const [, month, day] = spec.date.split("-");
  const storiesByKey = new Map(spec.stories.map((s) => [s.key, s]));
  const assets = options.assets ?? {};

  // Auto-merge narrow 9:16 subtitles into wide 24-em lower-third lines if caller didn't pre-chunk at 24em.
  const maxSubWidth = timing.subtitles.reduce(
    (mx, c) => Math.max(mx, visualWidth(c.tokens.map((tok) => tok.text).join(""))),
    0,
  );
  const effectiveTiming = maxSubWidth <= 17.5 ? mergeSubtitlesForLandscape(timing, SUBTITLE_MAX_EM_16X9) : timing;
  const timingById = new Map(effectiveTiming.beats.map((b) => [b.beatId, b]));

  const leadBeats = spec.beats.filter((b) => b.section === "lead" || b.section === "co_lead");
  const rapidBeats = spec.beats.filter((b) => b.type === "rapid_card");
  const chapters = buildChapters(spec.beats, effectiveTiming);

  const track0Nodes: string[] = [];
  const beatNodes: string[] = [];
  const beatMetaForScript: Array<{
    id: string;
    idx: number;
    type: StoryboardBeat["type"];
    section: StoryboardBeat["section"];
    start: number;
    end: number;
    audioStart: number;
    audioEnd: number;
  }> = [];

  spec.beats.forEach((beat, idx) => {
    const bt = timingById.get(beat.id);
    if (!bt) return;
    const dur = Math.max(0.1, bt.end - bt.start);
    const story = beat.entryKey ? storiesByKey.get(beat.entryKey) : undefined;
    const asset = assets[beat.id] ?? null;

    if (asset?.kind === "video") {
      const slotCls = beat.type === "cold_open_hook" ? "ls-full-slot" : "ls-right-slot";
      track0Nodes.push(
        `<video id="bgv-${idx}" class="clip ls-bg-video ${slotCls}" data-start="${t(bt.start)}" data-duration="${t(dur)}" data-track-index="0" src="${escapeHtml(asset.src)}" muted playsinline preload="auto"></video>`,
      );
    }

    const leadPos = leadBeats.findIndex((b) => b.id === beat.id);
    const rapidPos = rapidBeats.findIndex((b) => b.id === beat.id);
    const html = renderLandscapeBeatMarkup(beat, idx, spec, asset, story, {
      leadStep: leadPos >= 0 && leadBeats.length > 1 ? `${pad2(leadPos + 1)}/${pad2(leadBeats.length)}` : undefined,
      rapidIndex: rapidPos >= 0 ? rapidPos : undefined,
      rapidTotal: rapidBeats.length || undefined,
      visualStyle,
      plateSrc,
    });

    beatNodes.push(
      `<section id="beat-${idx}" class="clip beat beat-${beat.type} mood-${beat.colorMood}" data-start="${t(bt.start)}" data-duration="${t(dur)}" data-track-index="1">${html}</section>`,
    );

    beatMetaForScript.push({
      id: beat.id,
      idx,
      type: beat.type,
      section: beat.section,
      start: bt.start,
      end: bt.end,
      audioStart: bt.audioStart,
      audioEnd: bt.audioEnd,
    });
  });

  const eggBeatIds = new Set(spec.beats.filter((b) => b.type === "egg_punchline").map((b) => b.id));
  const subtitleNodes: string[] = [];
  const subScriptData: Array<{
    start: number;
    end: number;
    words: Array<{ at: number; end: number; hl: boolean }>;
  }> = [];

  effectiveTiming.subtitles.forEach((clip: SubtitleClip, k: number) => {
    const dur = Math.max(0.2, clip.end - clip.start);
    const onPaper = eggBeatIds.has(clip.beatId);
    const wordHtml = clip.tokens
      .map((tok) => {
        if (/^\s+$/.test(tok.text)) return " ";
        return `<span class="w${tok.highlight ? " kw" : ""}">${escapeHtml(tok.text)}</span>`;
      })
      .join("");
    subtitleNodes.push(
      `<div id="sub-${k}" class="clip sub${onPaper ? " on-paper" : ""}" data-start="${t(clip.start)}" data-duration="${t(dur)}" data-track-index="2"><p class="sub-pill">${wordHtml}</p></div>`,
    );
    subScriptData.push({
      start: clip.start,
      end: clip.end,
      words: clip.tokens
        .filter((tok) => !/^\s+$/.test(tok.text))
        .map((tok) => ({ at: tok.at, end: tok.end ?? tok.at + 0.16, hl: !!tok.highlight })),
    });
  });

  const timelinePayload = {
    duration: effectiveTiming.duration,
    mode,
    aspect: "16:9" as const,
    visualStyle,
    chapters,
    beats: beatMetaForScript,
    subtitles: subScriptData,
    palette: isEditorial
      ? {
          chromeNormal: E.ink,
          chromeDateNormal: E.accent,
          chromeVolNormal: E.inkMuted,
          chromeVolBgNormal: E.panelBg,
          chromeVolBorderNormal: E.line,
          progBgNormal: E.line,
          chromeEgg: E.skyInk,
          chromeDateEgg: edSubKw,
          chromeVolEgg: E.skyInk,
          chromeVolBgEgg: "rgba(255,255,255,0.10)",
          chromeVolBorderEgg: "rgba(255,255,255,0.24)",
          progBgEgg: "rgba(255,255,255,0.18)",
          subUpcoming: "#f4ecee",
          subActive: edSubActive,
          subKw: edSubKw,
          subKwBg: edSubKwBg,
          subKwSettled: edSubActive,
        }
      : {
          chromeNormal: C.ink,
          chromeDateNormal: C.gold,
          chromeVolNormal: C.dim,
          chromeVolBgNormal: "rgba(255,255,255,0.08)",
          chromeVolBorderNormal: "rgba(255,217,160,0.18)",
          progBgNormal: "rgba(255,255,255,0.16)",
          chromeEgg: C.paperInk,
          chromeDateEgg: C.paperStamp,
          chromeVolEgg: C.paperDim,
          chromeVolBgEgg: "rgba(42,31,22,0.08)",
          chromeVolBorderEgg: "rgba(42,31,22,0.22)",
          progBgEgg: "rgba(42,31,22,0.16)",
          subUpcoming: "#ede6da",
          subActive: C.gold,
          subKw: C.heat,
          subKwBg: "rgba(255,106,26,0.22)",
          subKwSettled: C.gold,
        },
  };

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=${VIDEO_SIZE_16X9.width}, height=${VIDEO_SIZE_16X9.height}">
<title>${escapeHtml(WECHAT_COLUMN)} · ${escapeHtml(spec.date)} · 16:9</title>
${options.gsapSrc ? `<script src="${escapeHtml(options.gsapSrc)}"></script>` : ""}
<style>
${fontFaceCss(options.fonts)}
:root {
  --obsidian: ${C.obsidian};
  --obsidian-alt: ${C.obsidianAlt};
  --glass: ${C.glass};
  --glass-border: ${C.glassBorder};
  --ink: ${C.ink};
  --dim: ${C.dim};
  --heat: ${C.heat};
  --gold: ${C.gold};
  --brass: ${C.brass};
  --up: ${C.up};
  --alert: ${C.alert};
  --paper: ${C.paper};
  --paper-ink: ${C.paperInk};
  --paper-dim: ${C.paperDim};
  --paper-stamp: ${C.paperStamp};
  --paper-rule: ${C.paperRule};
  --font-sans: "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  --font-serif-zh: "Editorial Serif SC", "Songti SC", "Noto Serif SC", "STSong", Georgia, serif;
  --font-serif: "Instrument Serif", Georgia, serif;
  --font-num: "Big Shoulders Display", "Noto Sans SC", sans-serif;
  --font-mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  --ed-paper: ${E.paperBg};
  --ed-panel: ${E.panelBg};
  --ed-ink: ${E.ink};
  --ed-muted: ${E.inkMuted};
  --ed-accent: ${E.accent};
  --ed-accent-soft: ${E.accentSoft};
  --sky-dark: ${E.skyDark};
  --sky-ink: ${E.skyInk};
  --ed-line: ${E.line};
  --ed-sub-hi: ${edSubActive};
  --ed-sub-kw: ${edSubKw};
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--obsidian); color: var(--ink); font-family: var(--font-sans); -webkit-font-smoothing: antialiased; }
#root { position: relative; width: ${VIDEO_SIZE_16X9.width}px; height: ${VIDEO_SIZE_16X9.height}px; overflow: hidden; background: var(--obsidian); }
.num-display { font-family: var(--font-num); font-weight: 800; font-variant-numeric: tabular-nums; letter-spacing: 0.02em; }
.tk { display: inline-block; }
.tk-grp { display: inline-block; white-space: nowrap; }
.tk.hl { color: var(--gold); box-shadow: inset 0 -10px 0 ${C.heat}5c; border-radius: 4px; padding: 0 2px; }
${BRAND_WORDMARK_CSS}

/* Track 0 Video Slots (HyperFrames direct children of #root) */
.ls-bg-video { position: absolute; z-index: 10; object-fit: cover; overflow: hidden; }
.ls-bg-video.ls-full-slot { left: ${SAFE_ZONES_16X9.left}px; top: ${SAFE_ZONES_16X9.stageTop}px; width: ${SAFE_ZONES_16X9.contentWidth}px; height: 788px; border-radius: 28px; }
.ls-bg-video.ls-right-slot { left: ${SAFE_ZONES_16X9.left + SAFE_ZONES_16X9.leftColWidth + SAFE_ZONES_16X9.colGap}px; top: ${SAFE_ZONES_16X9.stageTop}px; width: ${SAFE_ZONES_16X9.rightColWidth}px; height: 788px; border-radius: 26px; }

/* Atmospheric Backdrop & Egg Mood Flip Plate */
.ls-glow { position: absolute; width: 1200px; height: 1200px; border-radius: 50%; z-index: 2; pointer-events: none; }
.ls-glow.a { right: -260px; top: -540px; background: radial-gradient(circle, ${C.heat}2e 0%, ${C.heat}00 62%); }
.ls-glow.b { left: -340px; bottom: -580px; background: radial-gradient(circle, ${C.brass}22 0%, ${C.brass}00 60%); }
.grain { position: absolute; inset: 0; z-index: 4; opacity: 0.024; pointer-events: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='180' height='180' filter='url(%23n)'/%3E%3C/svg%3E"); }
#egg-paper-plate { position: absolute; inset: 0; z-index: 5; opacity: 0; pointer-events: none;
  background: radial-gradient(circle at 84% 18%, rgba(163,50,28,0.10), transparent 52%),
              radial-gradient(circle at 14% 84%, rgba(176,128,47,0.14), transparent 52%),
              var(--paper); }

/* Top Masthead Chrome (y: 48..100, x: 72..1848) */
.chrome { position: absolute; top: ${SAFE_ZONES_16X9.top}px; left: ${SAFE_ZONES_16X9.left}px; right: ${SAFE_ZONES_16X9.right}px; z-index: 20; color: var(--ink); }
.chrome-row { display: flex; align-items: center; justify-content: space-between; height: 50px; }
.brand-lock { display: flex; align-items: center; gap: 14px; }
.brand-logo { width: 38px; height: 38px; border-radius: 10px; box-shadow: 0 4px 14px rgba(0,0,0,0.35); }
.brand-lock .brand-wordmark-text { font-size: 36px; }
.brand-sep { width: 1.5px; height: 22px; background: var(--brass); opacity: 0.55; }
.brand-col { font-size: 24px; font-weight: 700; letter-spacing: 2.5px; display: flex; align-items: center; gap: 9px; }
.brand-col i { width: 9px; height: 9px; border-radius: 50%; background: var(--heat); }
.chrome-date { display: flex; align-items: center; gap: 12px; }
.date-big { font-size: 36px; line-height: 1; color: var(--gold); }
.vol-pill { font-family: var(--font-mono); font-size: 20px; font-weight: 700; padding: 4px 12px; border-radius: 8px;
  background: rgba(255,255,255,0.08); border: 1px solid rgba(255,217,160,0.18); color: var(--dim); letter-spacing: 1px; }

/* Segmented Broadcast Chapter Progress Scrubber (y: 930..958, bottom: 122px) */
#ls-chapter-bar { position: absolute; left: ${SAFE_ZONES_16X9.left}px; right: ${SAFE_ZONES_16X9.right}px; bottom: ${SAFE_ZONES_16X9.scrubberBottom}px; height: 28px; z-index: 22;
  display: flex; align-items: center; gap: 22px; }
.ls-ch-badge { position: relative; width: 220px; height: 28px; flex-shrink: 0; }
.ch-tag { position: absolute; left: 0; top: 0; height: 28px; display: inline-flex; align-items: center; gap: 8px; opacity: 0;
  font-family: var(--font-mono); font-size: 20px; font-weight: 700; letter-spacing: 0.08em; color: var(--gold); white-space: nowrap; }
.ch-tag.is-first { opacity: 1; }
.ch-idx { font-size: 24px; line-height: 1; }
.ch-dot { opacity: 0.5; }
.ch-name { font-family: var(--font-sans); font-size: 20px; font-weight: 700; letter-spacing: 1.5px; color: var(--ink); }
.prog-bar { flex: 1; display: flex; gap: 8px; align-items: center; }
.prog-seg { height: 7px; border-radius: 999px; background: rgba(255,255,255,0.16); overflow: hidden; position: relative; }
.prog-seg b { display: block; width: 100%; height: 100%; background: linear-gradient(90deg, var(--heat), var(--gold)); transform-origin: 0 50%; transform: scaleX(0); border-radius: 999px; }
.ls-ch-site { font-family: var(--font-mono); font-size: 19px; font-weight: 700; letter-spacing: 1.5px; color: var(--dim); flex-shrink: 0; }

/* Main Stage Container (y: 122..910, h = 788px, w = 1776px) */
.beat { position: absolute; inset: 0; z-index: 12; }
.ls-stage { position: absolute; top: ${SAFE_ZONES_16X9.stageTop}px; left: ${SAFE_ZONES_16X9.left}px; right: ${SAFE_ZONES_16X9.right}px; bottom: ${SAFE_ZONES_16X9.stageBottom}px; display: flex; }

/* Split-Pane Standard Beats (46% Left Editorial | 54% Right Framed Visual) */
.ls-split { gap: ${SAFE_ZONES_16X9.colGap}px; align-items: stretch; }
.ls-left-col { width: ${SAFE_ZONES_16X9.leftColWidth}px; flex-shrink: 0; display: flex; flex-direction: column; min-height: 0; }
.ls-right-col { width: ${SAFE_ZONES_16X9.rightColWidth}px; flex-shrink: 0; display: flex; flex-direction: column; min-height: 0; }

/* Right Framed Visual Showcase */
.ls-media-frame { position: relative; width: 100%; height: 100%; border-radius: 26px; overflow: hidden;
  border: 1.5px solid var(--glass-border); background: #0c0907; box-shadow: 0 26px 68px rgba(0,0,0,0.48); }
.ls-media-img { width: 100%; height: 100%; object-fit: cover; object-position: 22% 44%; display: block; transform-origin: 34% 44%; }
.ls-media-scrim { position: absolute; inset: 0; pointer-events: none;
  background: linear-gradient(180deg, rgba(12,18,24,0.22) 0%, transparent 32%, transparent 72%, rgba(12,18,24,0.52) 100%); }
.ls-media-tag { position: absolute; left: 22px; top: 22px; padding: 7px 18px; border-radius: 999px;
  background: rgba(18,44,55,0.84); border: 1px solid rgba(255,255,255,0.24); color: #f8fafc;
  font-size: 22px; font-weight: 700; letter-spacing: 2px; }
.ls-media-credit { position: absolute; right: 20px; bottom: 18px; padding: 7px 16px; border-radius: 10px;
  background: rgba(12,16,20,0.78); border: 1px solid rgba(255,255,255,0.16); color: #e8eef4;
  font-family: var(--font-mono); font-size: 19px; letter-spacing: 1px; }
.ls-media-fallback { width: 100%; height: 100%; border-radius: 26px; padding: 40px; display: flex; flex-direction: column; justify-content: flex-end;
  background: linear-gradient(145deg, var(--sky-dark) 0%, var(--ed-accent) 100%); color: var(--sky-ink); border: 1.5px solid var(--glass-border); }
.ls-fb-date { font-size: 200px; line-height: 0.85; opacity: 0.25; }
.ls-fb-sub { font-family: var(--font-mono); font-size: 24px; letter-spacing: 3px; opacity: 0.88; }
.ls-aperture { position: relative; width: 100%; height: 100%; border-radius: 26px; border: 1.5px solid rgba(255,217,160,0.30);
  background: linear-gradient(180deg, rgba(12,9,7,0.08) 0%, rgba(12,9,7,0.58) 100%); padding: 26px; display: flex; flex-direction: column; justify-content: space-between; }
.ls-aperture .corner { position: absolute; width: 22px; height: 22px; border-color: var(--gold); border-style: solid; border-width: 0; }
.ls-aperture .tl { top: 14px; left: 14px; border-top-width: 3px; border-left-width: 3px; }
.ls-aperture .tr { top: 14px; right: 14px; border-top-width: 3px; border-right-width: 3px; }
.ls-aperture .bl { bottom: 14px; left: 14px; border-bottom-width: 3px; border-left-width: 3px; }
.ls-aperture .br { bottom: 14px; right: 14px; border-bottom-width: 3px; border-right-width: 3px; }
.aperture-pill { align-self: flex-start; display: inline-flex; align-items: center; gap: 10px; padding: 7px 16px; border-radius: 999px;
  background: rgba(12,9,7,0.78); border: 1px solid rgba(255,217,160,0.24); font-family: var(--font-mono); font-size: 20px; color: var(--gold); letter-spacing: 2px; }
.aperture-pill i { width: 8px; height: 8px; border-radius: 50%; background: var(--heat); }
.ls-aperture-cap { font-size: 30px; font-weight: 700; line-height: 1.38; color: #ffffff; text-shadow: 0 4px 18px rgba(0,0,0,0.75); }

/* Widescreen Cold-Open Hook (Full 1776×788) */
.ls-hook-canvas { position: relative; width: 100%; height: 100%; border-radius: 28px; overflow: hidden;
  border: 1.5px solid var(--glass-border); background: var(--sky-dark); box-shadow: 0 28px 72px rgba(0,0,0,0.42); }
.ls-hook-canvas.video-cutout { background: transparent; box-shadow: none; }
.ls-hook-bg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: 62% 44%; transform-origin: 58% 45%; }
.ls-hook-fallback { position: absolute; inset: 0; background: linear-gradient(135deg, var(--sky-dark) 0%, var(--ed-accent) 100%); }
.ls-hook-scrim { position: absolute; inset: 0; pointer-events: none;
  background: linear-gradient(96deg, rgba(14,26,34,0.94) 0%, rgba(14,26,34,0.82) 42%, rgba(14,26,34,0.30) 68%, rgba(14,26,34,0.12) 100%); }
.ls-hook-body { position: relative; z-index: 4; width: 58%; height: 100%; padding: 54px 60px; display: flex; flex-direction: column; justify-content: space-between; color: #ffffff; }
.ls-hook-pills { display: flex; align-items: center; gap: 16px; }
.ls-hook-pill { padding: 9px 22px; border-radius: 999px; background: var(--heat); color: #120c08; font-size: 25px; font-weight: 700; letter-spacing: 2.5px; }
.ls-hook-stat { padding: 6px 20px; border-radius: 12px; background: rgba(255,255,255,0.14); border: 1px solid rgba(255,255,255,0.32);
  color: #ffd9a0; font-size: 38px; line-height: 1; }
.ls-hook-kicker { margin-top: 28px; font-family: var(--font-mono); font-size: 24px; font-weight: 600; letter-spacing: 0.08em; color: #ffd6e0; }
.ls-hook-title { margin: 14px 0 0; font-family: var(--font-serif-zh); font-weight: 900; line-height: 1.24; color: #ffffff; text-wrap: balance; text-shadow: 0 6px 24px rgba(0,0,0,0.42); }
.ls-hook-title .tk.hl { color: #ffd6e0; box-shadow: inset 0 -13px 0 rgba(255,143,171,0.34); }
.ls-hook-sub { margin: 18px 0 0; font-size: 30px; line-height: 1.45; color: rgba(244,247,250,0.84); }
.ls-hook-foot { margin-top: auto; padding-top: 20px; border-top: 1px solid rgba(255,255,255,0.22);
  display: flex; align-items: center; justify-content: space-between; font-size: 24px; font-weight: 600; color: rgba(244,247,250,0.84); }
.ls-hook-site { font-family: var(--font-mono); font-size: 23px; font-weight: 700; color: #ffd9a0; }

/* Shared Left-Column Beat Chrome & Typography */
.beat-head { display: flex; align-items: center; gap: 12px; flex-wrap: nowrap; min-height: 44px; }
.role-badge { padding: 5px 18px; border-radius: 10px; background: var(--heat); color: #120c08; font-size: 25px; font-weight: 700; letter-spacing: 2px; white-space: nowrap; }
.step-pill { font-size: 28px; line-height: 1; padding: 6px 13px; border-radius: 9px; background: rgba(255,217,160,0.12); border: 1px solid rgba(255,217,160,0.24); color: var(--gold); }
.head-meta { display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1; }
.cat-chip { padding: 4px 12px; border-radius: 8px; background: rgba(217,164,65,0.18); border: 1px solid rgba(217,164,65,0.38); color: var(--gold); font-size: 22px; font-weight: 700; white-space: nowrap; }
.src-tag { font-family: var(--font-mono); font-size: 22px; color: var(--dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ls-title { margin: 18px 0 0; line-height: 1.26; font-weight: 700; letter-spacing: -0.015em; text-wrap: balance; }
.ls-title.compact { font-size: 44px; margin-top: 16px; }

/* Left Cards */
.ls-card { margin-top: 22px; flex: 1; border-radius: 24px; padding: 32px 34px; background: var(--glass); border: 1.5px solid var(--glass-border);
  display: flex; flex-direction: column; justify-content: center; gap: 22px; }
.ls-body-copy { margin: 0; font-size: 32px; line-height: 1.5; color: var(--ink); }
.ls-entity-pills { display: flex; flex-wrap: wrap; gap: 10px; }
.ls-epill { padding: 7px 16px; border-radius: 999px; background: rgba(255,255,255,0.08); border: 1px solid var(--glass-border); font-size: 22px; font-weight: 700; color: var(--dim); }
.ls-epill.primary { background: ${C.heat}26; border-color: ${C.heat}66; color: var(--gold); }

/* KPI Panel (16:9 Left Column) */
.kpi-panel { margin-top: 20px; flex: 1; border-radius: 24px; padding: 28px 32px; background: var(--glass);
  border: 1.5px solid var(--glass-border); box-shadow: 0 22px 54px rgba(0,0,0,0.45); display: flex; flex-direction: column; justify-content: space-between; }
.kpi-top-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.kpi-kicker { font-family: var(--font-mono); font-size: 21px; letter-spacing: 2.5px; color: var(--brass); text-transform: uppercase; }
.delta-pill { padding: 6px 16px; border-radius: 999px; font-size: 23px; font-weight: 700; }
.delta-pill.up { background: rgba(56,211,159,0.16); border: 1px solid rgba(56,211,159,0.45); color: var(--up); }
.delta-pill.alert { background: rgba(255,77,61,0.18); border: 1px solid rgba(255,77,61,0.50); color: #ff7a6e; }
.delta-pill.neutral { background: rgba(255,217,160,0.14); border: 1px solid rgba(255,217,160,0.34); color: var(--gold); }
.kpi-hero-row { display: flex; align-items: baseline; gap: 14px; margin-top: 8px; }
.kpi-value { line-height: 0.94; color: var(--gold); }
.kpi-panel.mood-up .kpi-value { color: var(--up); }
.kpi-panel.mood-alert .kpi-value { color: #ff6e5e; }
.ls-kpi-unit { font-size: 36px; font-weight: 700; color: var(--dim); }
.ls-kpi-label { margin-top: 10px; font-size: 33px; font-weight: 700; line-height: 1.32; color: var(--ink); text-wrap: balance; }
.kpi-chart { width: 100%; height: 124px; margin-top: 14px; display: block; overflow: visible; }
.chart-line { stroke-dasharray: 100; stroke-dashoffset: 100; }
.chart-bar { transform-origin: center bottom; }
.ls-kpi-note { margin-top: 12px; padding-top: 12px; border-top: 1px solid rgba(255,217,160,0.14); font-size: 25px; color: var(--dim); }

/* Comparison Split (16:9 Left Column) */
.ls-cmp-stack { margin-top: 20px; flex: 1; display: flex; flex-direction: column; justify-content: center; gap: 14px; }
.ls-cmp-card { border-radius: 22px; padding: 26px 30px; border: 1.5px solid var(--glass-border); }
.cmp-before { background: rgba(255,255,255,0.045); }
.cmp-after { background: linear-gradient(135deg, ${C.heat}22 0%, rgba(23,18,13,0.92) 70%); border-color: ${C.heat}77; border-left: 7px solid var(--heat); }
.cmp-tag { display: inline-block; padding: 5px 14px; border-radius: 8px; background: rgba(255,255,255,0.09); color: var(--dim); font-size: 22px; font-weight: 700; letter-spacing: 2px; }
.cmp-tag.hot { background: var(--heat); color: #120c08; }
.ls-cmp-text { margin-top: 14px; font-size: 34px; font-weight: 700; line-height: 1.36; color: var(--ink); text-wrap: balance; }
.cmp-before .ls-cmp-text { color: var(--dim); }
.cmp-verdict { margin-top: 12px; font-size: 25px; font-weight: 700; color: var(--gold); }
.cmp-arrow { display: flex; justify-content: center; margin: -4px 0; }

/* Source Evidence Window (16:9 Left Dossier & Right Screenshot) */
.evidence-window { flex: 1; border-radius: 24px; overflow: hidden; display: flex; flex-direction: column;
  background: #14110e; border: 1.5px solid rgba(255,217,160,0.24); box-shadow: 0 22px 54px rgba(0,0,0,0.48); }
.ls-dossier { margin-top: 20px; }
.evidence-chrome { height: 48px; padding: 0 18px; background: rgba(255,255,255,0.055); border-bottom: 1px solid rgba(255,255,255,0.09);
  display: flex; align-items: center; gap: 12px; flex-shrink: 0; }
.win-dots { display: flex; gap: 7px; }
.win-dots i { width: 11px; height: 11px; border-radius: 50%; background: rgba(255,217,160,0.28); }
.win-dots i:first-child { background: var(--heat); }
.win-domain { font-family: var(--font-mono); font-size: 20px; color: var(--ink); background: rgba(0,0,0,0.34); padding: 4px 12px; border-radius: 7px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.win-badge { margin-left: auto; font-size: 20px; font-weight: 700; color: var(--gold); padding: 4px 11px; border-radius: 7px; background: rgba(255,106,26,0.18); white-space: nowrap; }
.evidence-viewport { position: relative; flex: 1; overflow: hidden; background: #0b0908; display: flex; align-items: center; justify-content: center; }
.evidence-blur { position: absolute; inset: -10%; width: 120%; height: 120%; object-fit: cover; filter: blur(24px) brightness(0.32); }
.evidence-img { position: relative; z-index: 2; width: 100%; height: 100%; object-fit: contain; padding: 14px; }
.focus-band { position: absolute; left: 0; right: 0; z-index: 3; background: ${C.heat}22; border-top: 3px solid var(--heat); border-bottom: 3px solid var(--heat); }
.evidence-scan { position: absolute; left: 0; right: 0; top: 15%; height: 4px; z-index: 3; background: linear-gradient(90deg, transparent, var(--gold), transparent); opacity: 0.7; }
.evidence-credit { padding: 9px 18px; font-family: var(--font-mono); font-size: 19px; color: var(--dim); background: rgba(0,0,0,0.45); border-top: 1px solid rgba(255,255,255,0.06); }
.ls-dossier-body { flex: 1; padding: 34px 36px; display: flex; flex-direction: column; justify-content: center; gap: 20px; background: #130f0c; }
.dossier-kicker { font-family: var(--font-mono); font-size: 21px; letter-spacing: 2.5px; color: var(--brass); }
.ls-dossier-excerpt { font-size: 36px; font-weight: 700; line-height: 1.45; color: var(--ink); text-wrap: balance; }
.dossier-lines { display: flex; flex-direction: column; gap: 9px; opacity: 0.25; }
.dossier-lines span { height: 7px; border-radius: 4px; background: var(--dim); width: 88%; }
.dossier-lines span.short { width: 52%; }

/* Insight Slab & What's Next (16:9 Left Column) */
.ls-insight-slab { margin-top: 22px; flex: 1; border-radius: 26px; padding: 38px 38px; background: var(--glass);
  border: 1.5px solid var(--glass-border); border-left: 8px solid var(--brass); display: flex; flex-direction: column; justify-content: center; position: relative; }
.insight-kicker { display: flex; align-items: center; gap: 12px; font-size: 23px; font-weight: 700; letter-spacing: 3px; color: var(--gold); }
.insight-kicker .rule { width: 32px; height: 3px; background: var(--heat); border-radius: 2px; }
.insight-quote-mark { position: absolute; right: 28px; top: 4px; font-family: var(--font-serif); font-style: italic; font-size: 170px; line-height: 1; color: var(--brass); opacity: 0.20; }
.insight-copy { margin: 22px 0 0; font-weight: 700; line-height: 1.42; color: var(--ink); text-wrap: balance; position: relative; z-index: 2; }
.insight-foot { margin-top: 28px; display: flex; align-items: center; gap: 10px; font-size: 24px; color: var(--dim); }
.insight-attr { font-weight: 700; color: var(--gold); }

.ls-next-list { list-style: none; margin: 22px 0 0; padding: 0; display: flex; flex-direction: column; gap: 16px; position: relative; flex: 1; justify-content: center; }
.ls-next-list::before { content: ""; position: absolute; left: 36px; top: 24px; bottom: 24px; width: 3px; background: linear-gradient(180deg, var(--heat), rgba(217,164,65,0.18)); }
.ls-next-item { display: flex; align-items: center; gap: 20px; padding: 22px 24px; border-radius: 20px; background: var(--glass);
  border: 1.5px solid var(--glass-border); position: relative; z-index: 2; }
.next-num { width: 54px; height: 54px; border-radius: 14px; flex-shrink: 0; background: ${C.heat}26; border: 1.5px solid var(--heat);
  color: var(--gold); font-size: 34px; display: flex; align-items: center; justify-content: center; }
.ls-next-text { font-size: 32px; font-weight: 700; line-height: 1.34; color: var(--ink); text-wrap: balance; }

/* Rapid-Fire Spotlight (16:9 Left Column) */
.rapid-bar { display: flex; align-items: center; gap: 16px; }
.rapid-counter { font-size: 40px; line-height: 1; color: var(--gold); }
.rapid-counter em { font-style: normal; font-size: 28px; color: var(--dim); margin-left: 2px; }
.rapid-dots { margin-left: auto; display: flex; align-items: center; gap: 9px; }
.rapid-dots i { display: block; width: 12px; height: 9px; border-radius: 999px; background: rgba(255,255,255,0.18); }
.rapid-dots i.done { background: var(--brass); }
.rapid-dots i.active { width: 42px; background: linear-gradient(90deg, var(--heat), var(--gold)); }
.ls-rapid-stack { margin-top: 18px; flex: 1; display: flex; flex-direction: column; gap: 18px; min-height: 0; }
.ls-rapid-body { position: relative; border-radius: 22px; padding: 26px 28px; background: var(--glass); border: 1.5px solid var(--glass-border);
  overflow: hidden; display: flex; flex-direction: column; justify-content: center; }
.rapid-watermark { position: absolute; right: 20px; top: -8px; font-size: 138px; line-height: 1; color: var(--heat); opacity: 0.08; pointer-events: none; }
.rapid-meta { display: flex; align-items: center; gap: 10px; position: relative; z-index: 2; }
.ls-rapid-title { margin: 12px 0 0; font-weight: 700; line-height: 1.3; color: var(--ink); text-wrap: balance; position: relative; z-index: 2; }
.ls-rapid-punch { margin-top: 14px; display: inline-flex; align-items: center; gap: 10px; align-self: flex-start; padding: 8px 16px;
  border-radius: 10px; background: ${C.heat}1f; border: 1px solid ${C.heat}55; font-size: 24px; font-weight: 700; color: var(--gold); position: relative; z-index: 2; }
.punch-bar { width: 5px; height: 22px; border-radius: 3px; background: var(--heat); }
.ls-rapid-signal { flex: 1; min-height: 290px; display: flex; flex-direction: column; }

/* Procedural Cards inside Left Rapid Signal */
.proc-card { position: relative; flex: 1; border-radius: 22px; padding: 26px 28px; overflow: hidden;
  background: linear-gradient(150deg, #1b140e 0%, #0e0a07 100%); border: 1.5px solid var(--glass-border); display: flex; flex-direction: column; justify-content: center; }
.proc-eyebrow { font-family: var(--font-mono); font-size: 19px; letter-spacing: 2.5px; color: var(--brass); text-transform: uppercase; position: relative; z-index: 2; }
.radar-svg { position: absolute; right: -60px; top: -40px; width: 320px; height: 320px; pointer-events: none; }
.proc-stat-val { position: relative; z-index: 2; margin-top: 6px; line-height: 0.94; color: var(--gold); }
.proc-stat-unit { font-family: var(--font-sans); font-size: 30px; font-weight: 700; color: var(--dim); margin-left: 8px; }
.proc-stat-label { position: relative; z-index: 2; margin-top: 10px; font-size: 28px; font-weight: 700; color: var(--ink); line-height: 1.3; }
.proc-bars { position: relative; z-index: 2; margin-top: 16px; height: 42px; display: flex; align-items: flex-end; gap: 9px; }
.proc-bars i { width: 16px; border-radius: 5px; background: linear-gradient(180deg, var(--gold), var(--heat)); opacity: 0.78; }
.proc-vs { gap: 10px; padding: 20px 24px; }
.vs-box { padding: 14px 18px; border-radius: 14px; background: rgba(255,255,255,0.045); border: 1px solid rgba(255,255,255,0.10); }
.vs-box.after { background: ${C.heat}20; border-color: ${C.heat}70; }
.vs-tag { font-size: 19px; font-weight: 700; letter-spacing: 2px; color: var(--dim); }
.vs-tag.hot { color: var(--gold); }
.vs-copy { margin-top: 6px; font-size: 26px; font-weight: 700; color: var(--ink); line-height: 1.32; }
.vs-bridge { display: flex; align-items: center; justify-content: center; gap: 10px; color: var(--heat); }
.vs-pill { padding: 3px 12px; border-radius: 999px; background: var(--heat); color: #120c08; font-family: var(--font-mono); font-size: 18px; font-weight: 700; }
.entity-grid { margin-top: 14px; display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.entity-tile { position: relative; padding: 16px 18px; border-radius: 14px; background: rgba(255,255,255,0.045); border: 1px solid rgba(255,217,160,0.16); display: flex; flex-direction: column; gap: 5px; }
.entity-tile.primary { background: ${C.heat}20; border-color: ${C.heat}66; }
.entity-role { font-family: var(--font-mono); font-size: 16px; letter-spacing: 2px; color: var(--brass); }
.entity-name { font-size: 26px; font-weight: 700; color: var(--ink); }
.entity-dot { position: absolute; right: 14px; top: 14px; width: 8px; height: 8px; border-radius: 50%; background: var(--brass); }
.entity-tile.primary .entity-dot { background: var(--heat); }
.proc-telemetry { margin-top: 14px; font-family: var(--font-mono); font-size: 17px; letter-spacing: 2px; color: var(--dim); opacity: 0.78; }
.proc-quote { border-left: 7px solid var(--brass); }
.quote-mark { font-family: var(--font-serif); font-style: italic; font-size: 84px; line-height: 0.65; color: var(--brass); opacity: 0.5; }
.quote-body { margin-top: 10px; font-size: 30px; font-weight: 700; line-height: 1.38; color: var(--ink); }
.quote-attr { margin-top: 16px; display: flex; align-items: center; gap: 10px; font-size: 22px; color: var(--gold); }
.quote-rule { width: 28px; height: 2.5px; background: var(--heat); }
.quote-role { color: var(--dim); }

/* 16:9 Egg Punchline (Full-Frame Inverted Split) */
.ls-egg-split { gap: 56px; align-items: center; }
.ls-egg-left { width: 44%; display: flex; flex-direction: column; color: var(--paper-ink); }
.ls-egg-right { flex: 1; display: flex; align-items: center; justify-content: center; }
.egg-header { display: flex; align-items: center; gap: 16px; }
.egg-stamp { display: inline-block; padding: 9px 24px; border-radius: 14px; border: 5px solid var(--paper-stamp);
  color: var(--paper-stamp); font-size: 38px; font-weight: 700; letter-spacing: 5px; transform: rotate(-5deg); }
.egg-subtag { font-family: var(--font-mono); font-size: 24px; font-weight: 700; color: var(--paper-dim); letter-spacing: 2px; }
.ls-egg-h2 { margin: 28px 0 0; line-height: 1.28; font-weight: 700; color: var(--paper-ink); text-wrap: balance; }
.egg-src { margin-top: 14px; font-family: var(--font-mono); font-size: 22px; color: var(--paper-dim); }
.ls-polaroid { width: 100%; border-radius: 22px; background: #fffdf8; padding: 38px 44px; border: 1.5px solid rgba(42,31,22,0.14);
  box-shadow: 0 28px 68px rgba(0,0,0,0.28); transform: rotate(1.4deg); display: flex; flex-direction: column; gap: 26px; }
.ls-polaroid img { width: 100%; max-height: 460px; object-fit: cover; border-radius: 12px; display: block; }
.polaroid.text-only { border-left: 9px solid var(--paper-stamp); }
.polaroid-kicker { display: flex; align-items: center; gap: 12px; font-family: var(--font-mono); font-size: 22px; font-weight: 700; letter-spacing: 3px; color: var(--paper-stamp); }
.polaroid-kicker span { font-family: var(--font-serif); font-style: italic; font-size: 56px; line-height: 0.6; }
.ls-polaroid-quote { font-size: 46px; font-weight: 700; line-height: 1.42; color: var(--paper-ink); text-wrap: balance; }
.polaroid-foot { display: flex; align-items: center; gap: 16px; }
.polaroid-rule { flex: 1; height: 2px; background: var(--paper-rule); }
.polaroid-cap { font-family: var(--font-mono); font-size: 21px; color: var(--paper-dim); letter-spacing: 2px; }

/* 16:9 Horizontal Closing Spread (Debate + Brand Bridge | 4K Plate Strip + 今日读数) */
.ls-closing-split { gap: 36px; align-items: stretch; }
.ls-closing-left { width: 47%; display: flex; flex-direction: column; justify-content: space-between; gap: 24px; }
.ls-closing-right { flex: 1; display: flex; flex-direction: column; justify-content: space-between; gap: 22px; }
.ls-debate { flex: 1; border-radius: 26px; padding: 34px 36px; background: var(--glass); border: 1.5px solid ${C.heat}55;
  display: flex; flex-direction: column; justify-content: center; }
.cta-pill { display: inline-flex; align-items: center; gap: 9px; align-self: flex-start; padding: 7px 18px; border-radius: 999px;
  background: var(--heat); color: #120c08; font-size: 24px; font-weight: 700; letter-spacing: 2px; }
.ls-cta-q { margin: 22px 0 0; line-height: 1.32; font-weight: 700; color: var(--ink); text-wrap: balance; }
.ls-cta-opts { margin-top: 26px; display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.cta-opt { display: flex; align-items: center; gap: 10px; padding: 14px 16px; border-radius: 14px; font-size: 25px; font-weight: 700;
  background: rgba(255,255,255,0.06); border: 1.5px solid rgba(255,217,160,0.24); color: var(--ink); }
.cta-opt b { width: 34px; height: 34px; border-radius: 9px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; font-family: var(--font-num); font-size: 24px; }
.cta-opt.opt-a b { background: var(--heat); color: #120c08; }
.cta-opt.opt-b b { background: rgba(255,217,160,0.2); color: var(--gold); }
.ls-bridge { border-radius: 24px; padding: 22px 26px; background: var(--glass); border: 1.5px solid var(--glass-border);
  display: flex; flex-direction: row; align-items: center; gap: 20px; }
.cta-logo-wrap { display: flex; align-items: center; gap: 14px; flex-shrink: 0; }
.cta-logo { width: 58px; height: 58px; border-radius: 14px; box-shadow: 0 6px 18px rgba(0,0,0,0.32); }
.cta-wordmark .brand-wordmark-text { font-size: 46px; color: var(--ink); }
.ed-bridge-copy { display: flex; flex-direction: column; gap: 5px; min-width: 0; flex: 1; }
.cta-link-bar { font-size: 24px; color: var(--dim); line-height: 1.35; }
.cta-link-bar b { color: var(--gold); font-weight: 700; }
.cta-cadence { font-family: var(--font-mono); font-size: 19px; color: var(--dim); letter-spacing: 1.2px; }
.ls-closing-plate { position: relative; height: 268px; border-radius: 24px; overflow: hidden; border: 1.5px solid var(--glass-border); flex-shrink: 0; }
.ls-closing-plate img { width: 100%; height: 100%; object-fit: cover; object-position: 48% 42%; display: block; }
.ls-closing-plate span { position: absolute; right: 16px; bottom: 14px; padding: 5px 14px; border-radius: 8px;
  background: rgba(14,26,34,0.78); color: #f4f7fa; font-family: var(--font-mono); font-size: 18px; letter-spacing: 1px; }
.reading-card { flex: 1; border-radius: 26px; padding: 30px 34px; background: var(--glass); border: 1.5px solid var(--glass-border);
  display: flex; flex-direction: column; justify-content: space-between; gap: 16px; }
.reading-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.reading-kicker { font-family: var(--font-mono); font-size: 22px; font-weight: 700; letter-spacing: 0.08em; color: var(--gold); }
.reading-k { font-family: var(--font-mono); font-size: 21px; font-weight: 700; color: var(--ink); padding: 5px 14px; border-radius: 999px;
  background: rgba(255,217,160,0.14); border: 1px solid rgba(255,217,160,0.28); }
.reading-metric-row { display: flex; align-items: baseline; gap: 18px; }
.reading-ratio { font-size: 108px; line-height: 0.86; color: var(--gold); }
.reading-cost-line { font-size: 26px; line-height: 1.4; color: var(--dim); font-weight: 600; }
.reading-axis-wrap { display: flex; flex-direction: column; gap: 6px; }
.reading-now-row { position: relative; height: 28px; }
.reading-now-pill { position: absolute; top: 0; padding: 2px 12px; border-radius: 999px; background: var(--heat); color: #120c08;
  font-family: var(--font-mono); font-size: 18px; font-weight: 700; white-space: nowrap; }
.reading-axis-track { position: relative; height: 14px; border-radius: 999px; background: rgba(255,255,255,0.14); border: 1px solid rgba(255,255,255,0.20); }
.reading-axis-fill { height: 100%; border-radius: 999px 0 0 999px; background: linear-gradient(90deg, var(--heat), var(--gold)); }
.reading-axis-needle { position: absolute; top: -5px; width: 4px; height: 24px; border-radius: 2px; background: #ffffff; transform: translateX(-50%); }
.reading-axis-labels { display: flex; justify-content: space-between; font-family: var(--font-mono); font-size: 18px; color: var(--dim); }
.reading-tagline { font-family: var(--font-serif-zh); font-size: 32px; font-weight: 700; color: var(--ink); line-height: 1.3; }

/* Lower-Third Landscape Subtitles (Centered at bottom: 34px, ~24em wide!) */
.sub { position: absolute; left: 120px; right: 120px; bottom: ${SAFE_ZONES_16X9.subtitleBottom}px; z-index: 30;
  display: flex; justify-content: center; pointer-events: none; }
.sub-pill { margin: 0; max-width: 1580px; padding: 12px 30px; border-radius: 16px;
  background: rgba(10, 8, 6, 0.92); border: 1px solid rgba(255, 217, 160, 0.20);
  box-shadow: 0 12px 32px rgba(0,0,0,0.52); text-align: center; font-size: 44px; line-height: 1.32; font-weight: 700;
  letter-spacing: 0.02em; color: #ede6da; white-space: nowrap; }
.sub.on-paper .sub-pill { background: #15110d; border-color: rgba(217,164,65,0.45); }
.sub .w { display: inline-block; color: #ede6da; opacity: 0.94; will-change: transform, color; }
.sub .w.kw { border-bottom: 3px solid transparent; padding: 0 3px; border-radius: 6px; }

/* ── Morning Editorial Plate Theme Overrides for 16:9 ── */
#root.style-editorial {
  --heat: ${E.accent};
  --gold: ${E.accent};
  --up: #167959;
  --alert: #b8293d;
  background: radial-gradient(circle at 88% 12%, ${E.accentSoft}99 0%, transparent 48%),
              radial-gradient(circle at 10% 88%, ${E.accentSoft}66 0%, transparent 46%),
              var(--ed-paper);
  color: var(--ed-ink);
}
#root.style-editorial .ls-glow { display: none; }
#root.style-editorial .grain { opacity: 0.018; }
#root.style-editorial #egg-paper-plate {
  background: radial-gradient(circle at 82% 18%, rgba(255,143,171,0.14), transparent 50%),
              radial-gradient(circle at 18% 82%, rgba(96,165,250,0.12), transparent 52%),
              var(--sky-dark);
}
#root.style-editorial .tk.hl { color: var(--ed-accent); box-shadow: inset 0 -11px 0 ${E.accent}2e; }
#root.style-editorial .chrome { color: var(--ed-ink); }
#root.style-editorial .chrome .wordmark-slash,
#root.style-editorial .ls-bridge .wordmark-slash {
  color: #b8842a; background: linear-gradient(160deg, #e0b354 8%, #bc862a 56%, #8c5e14 100%);
  -webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent;
}
#root.style-editorial .brand-sep { background: var(--ed-line); opacity: 1; }
#root.style-editorial .brand-col { font-family: var(--font-mono); color: var(--ed-accent); }
#root.style-editorial .brand-col i { background: var(--ed-accent); }
#root.style-editorial .date-big { color: var(--ed-accent); }
#root.style-editorial .vol-pill { background: var(--ed-panel); border-color: var(--ed-line); color: var(--ed-muted); }
#root.style-editorial .ch-tag { color: var(--ed-accent); }
#root.style-editorial .ch-name { color: var(--ed-ink); }
#root.style-editorial .prog-seg { background: var(--ed-line); }
#root.style-editorial .prog-seg b { background: linear-gradient(90deg, var(--ed-accent) 0%, #c89438 100%); }
#root.style-editorial .ls-ch-site { color: var(--ed-muted); }
#root.style-editorial .ls-media-frame { border-color: var(--ed-line); background: var(--sky-dark); box-shadow: 0 22px 54px rgba(26,20,23,0.14); }
#root.style-editorial .ls-hook-canvas { border-color: var(--ed-line); box-shadow: 0 24px 60px rgba(26,20,23,0.16); }
#root.style-editorial .ls-hook-pill { background: rgba(18,44,55,0.88); border: 1px solid rgba(255,255,255,0.28); color: #ffffff; }
#root.style-editorial .role-badge { background: var(--ed-accent); color: #ffffff; }
#root.style-editorial .step-pill { background: var(--ed-panel); border-color: var(--ed-line); color: var(--ed-accent); }
#root.style-editorial .cat-chip { background: var(--ed-accent-soft); border-color: var(--ed-line); color: var(--ed-accent); }
#root.style-editorial .src-tag { color: var(--ed-muted); }
#root.style-editorial .ls-title,
#root.style-editorial .ls-rapid-title,
#root.style-editorial .ls-cta-q,
#root.style-editorial .insight-copy { font-family: var(--font-serif-zh); font-weight: 700; color: var(--ed-ink); }
#root.style-editorial .ls-card,
#root.style-editorial .kpi-panel,
#root.style-editorial .evidence-window,
#root.style-editorial .ls-insight-slab,
#root.style-editorial .ls-next-item,
#root.style-editorial .ls-rapid-body,
#root.style-editorial .proc-card,
#root.style-editorial .ls-debate,
#root.style-editorial .ls-bridge,
#root.style-editorial .reading-card {
  position: relative; overflow: hidden; background: var(--ed-panel); border-color: var(--ed-line);
  box-shadow: 0 16px 40px rgba(26,20,23,0.08);
}
#root.style-editorial .kpi-panel::before,
#root.style-editorial .evidence-window::before,
#root.style-editorial .proc-card::before,
#root.style-editorial .ls-debate::before {
  content: ""; position: absolute; left: 0; right: 0; top: 0; height: 5px; background: var(--ed-accent); z-index: 4; pointer-events: none;
}
#root.style-editorial .proc-quote::before { display: none; }
#root.style-editorial .ls-body-copy,
#root.style-editorial .ls-dossier-excerpt,
#root.style-editorial .ls-kpi-label,
#root.style-editorial .ls-next-text,
#root.style-editorial .proc-stat-label,
#root.style-editorial .vs-copy,
#root.style-editorial .quote-body,
#root.style-editorial .entity-name { font-family: var(--font-serif-zh); color: var(--ed-ink); }
#root.style-editorial .ls-epill { background: var(--ed-paper); border-color: var(--ed-line); color: var(--ed-muted); }
#root.style-editorial .ls-epill.primary { background: var(--ed-accent-soft); border-color: var(--ed-accent); color: var(--ed-accent); }
#root.style-editorial .kpi-kicker,
#root.style-editorial .dossier-kicker,
#root.style-editorial .proc-eyebrow,
#root.style-editorial .insight-kicker,
#root.style-editorial .insight-attr,
#root.style-editorial .reading-kicker { color: var(--ed-accent); }
#root.style-editorial .kpi-value,
#root.style-editorial .proc-stat-val,
#root.style-editorial .reading-ratio { color: var(--ed-accent); }
#root.style-editorial .kpi-panel.mood-up .kpi-value { color: #167959; }
#root.style-editorial .kpi-panel.mood-alert .kpi-value { color: #b8293d; }
#root.style-editorial .delta-pill.up { background: #e3f7ef; border-color: #9be2c8; color: #126248; }
#root.style-editorial .delta-pill.alert { background: #fce7ea; border-color: #f3b5be; color: #a11f32; }
#root.style-editorial .delta-pill.neutral { background: var(--ed-accent-soft); border-color: var(--ed-line); color: var(--ed-accent); }
#root.style-editorial .ls-kpi-unit,
#root.style-editorial .ls-kpi-note,
#root.style-editorial .proc-stat-unit,
#root.style-editorial .insight-role,
#root.style-editorial .proc-telemetry,
#root.style-editorial .reading-cost-line,
#root.style-editorial .reading-axis-labels,
#root.style-editorial .cta-link-bar,
#root.style-editorial .cta-cadence { color: var(--ed-muted); }
#root.style-editorial .ls-kpi-note { border-top-color: var(--ed-line); }
#root.style-editorial .kpi-chart line { stroke: var(--ed-line); }
#root.style-editorial .kpi-chart .chart-dot { stroke: var(--ed-panel); }
#root.style-editorial .cmp-before { background: var(--ed-accent-soft); border-color: var(--ed-line); border-style: dashed; }
#root.style-editorial .cmp-before .cmp-tag { background: rgba(26,20,23,0.08); color: var(--ed-muted); }
#root.style-editorial .cmp-before .ls-cmp-text { color: var(--ed-muted); }
#root.style-editorial .cmp-after { background: var(--ed-panel); border-color: var(--ed-line); border-left: 7px solid var(--ed-accent); }
#root.style-editorial .cmp-tag.hot { background: var(--ed-accent); color: #ffffff; }
#root.style-editorial .cmp-after .ls-cmp-text { font-family: var(--font-serif-zh); color: var(--ed-ink); }
#root.style-editorial .cmp-verdict { color: var(--ed-accent); }
#root.style-editorial .cmp-arrow circle { fill: var(--ed-panel); stroke: var(--ed-accent); }
#root.style-editorial .cmp-arrow path { stroke: var(--ed-accent); }
#root.style-editorial .evidence-chrome { background: var(--ed-paper); border-bottom-color: var(--ed-line); }
#root.style-editorial .win-dots i { background: var(--ed-line); }
#root.style-editorial .win-dots i:first-child { background: var(--ed-accent); }
#root.style-editorial .win-domain { background: var(--ed-panel); color: var(--ed-ink); border: 1px solid var(--ed-line); }
#root.style-editorial .win-badge { background: var(--ed-accent-soft); color: var(--ed-accent); }
#root.style-editorial .evidence-viewport,
#root.style-editorial .evidence-credit { background: var(--ed-paper); color: var(--ed-muted); }
#root.style-editorial .ls-dossier-body { background: var(--ed-panel); }
#root.style-editorial .dossier-lines span { background: var(--ed-line); opacity: 1; }
#root.style-editorial .ls-insight-slab { border-left: 8px solid var(--ed-accent); }
#root.style-editorial .insight-kicker .rule,
#root.style-editorial .punch-bar,
#root.style-editorial .quote-rule { background: var(--ed-accent); }
#root.style-editorial .insight-quote-mark { color: var(--ed-accent); opacity: 0.14; }
#root.style-editorial .ls-next-list::before { background: linear-gradient(180deg, var(--ed-accent), var(--ed-line)); }
#root.style-editorial .next-num { background: var(--ed-accent-soft); border-color: var(--ed-accent); color: var(--ed-accent); }
#root.style-editorial .rapid-counter { color: var(--ed-ink); }
#root.style-editorial .rapid-counter em { color: var(--ed-muted); }
#root.style-editorial .rapid-dots i { background: var(--ed-line); }
#root.style-editorial .rapid-dots i.done { background: var(--ed-muted); opacity: 0.55; }
#root.style-editorial .rapid-dots i.active { background: var(--ed-accent); }
#root.style-editorial .rapid-watermark { color: var(--ed-accent); opacity: 0.08; }
#root.style-editorial .ls-rapid-punch { background: var(--ed-accent-soft); border-color: var(--ed-line); color: var(--ed-accent); }
#root.style-editorial .radar-svg circle, #root.style-editorial .radar-svg line { stroke: var(--ed-accent); }
#root.style-editorial .proc-bars i { background: linear-gradient(180deg, var(--ed-accent), ${E.accent}88); }
#root.style-editorial .vs-box { background: var(--ed-paper); border-color: var(--ed-line); }
#root.style-editorial .vs-box.after { background: var(--ed-panel); border-color: var(--ed-line); border-left: 6px solid var(--ed-accent); }
#root.style-editorial .vs-tag { color: var(--ed-muted); }
#root.style-editorial .vs-tag.hot { color: var(--ed-accent); }
#root.style-editorial .vs-bridge { color: var(--ed-accent); }
#root.style-editorial .vs-pill { background: var(--ed-accent); color: #ffffff; }
#root.style-editorial .entity-tile { background: var(--ed-paper); border-color: var(--ed-line); }
#root.style-editorial .entity-tile.primary { background: var(--ed-accent-soft); border-color: var(--ed-accent); }
#root.style-editorial .entity-role { color: var(--ed-muted); }
#root.style-editorial .entity-dot { background: var(--ed-muted); }
#root.style-editorial .entity-tile.primary .entity-dot { background: var(--ed-accent); }
#root.style-editorial .proc-quote { border-left: 7px solid var(--ed-accent); }
#root.style-editorial .quote-mark { color: var(--ed-accent); opacity: 0.25; }
#root.style-editorial .quote-attr { color: var(--ed-accent); }
#root.style-editorial .quote-role { color: var(--ed-muted); }
#root.style-editorial .ls-egg-left { color: var(--sky-ink); }
#root.style-editorial .egg-stamp { border-color: var(--ed-sub-kw); color: var(--ed-sub-kw); background: rgba(255,255,255,0.08); }
#root.style-editorial .egg-subtag { color: rgba(244,247,250,0.80); }
#root.style-editorial .ls-egg-h2 { font-family: var(--font-serif-zh); color: var(--sky-ink); }
#root.style-editorial .ls-egg-h2 .tk.hl { color: var(--ed-sub-kw); box-shadow: inset 0 -10px 0 rgba(255,143,171,0.26); }
#root.style-editorial .egg-src { color: rgba(244,247,250,0.68); }
#root.style-editorial .ls-polaroid { background: var(--ed-panel); border-color: rgba(255,255,255,0.24); box-shadow: 0 28px 64px rgba(0,0,0,0.42); }
#root.style-editorial .polaroid.text-only { border-left: 9px solid var(--ed-accent); }
#root.style-editorial .polaroid-kicker { color: var(--ed-accent); }
#root.style-editorial .ls-polaroid-quote { font-family: var(--font-serif-zh); color: var(--ed-ink); }
#root.style-editorial .ls-polaroid-quote .tk.hl { color: var(--ed-accent); box-shadow: inset 0 -10px 0 ${E.accent}2e; }
#root.style-editorial .polaroid-rule { background: var(--ed-line); }
#root.style-editorial .polaroid-cap { color: var(--ed-muted); }
#root.style-editorial .cta-pill { background: var(--ed-accent); color: #ffffff; }
#root.style-editorial .cta-opt { background: var(--ed-paper); border-color: var(--ed-line); color: var(--ed-ink); }
#root.style-editorial .cta-opt.opt-a b { background: var(--ed-accent); color: #ffffff; }
#root.style-editorial .cta-opt.opt-b b { background: var(--ed-accent-soft); color: var(--ed-accent); }
#root.style-editorial .cta-wordmark .brand-wordmark-text { color: var(--ed-ink); }
#root.style-editorial .cta-link-bar b { color: var(--ed-accent); }
#root.style-editorial .ls-closing-plate { border-color: var(--ed-line); }
#root.style-editorial .reading-k { color: var(--ed-ink); background: var(--ed-accent-soft); border-color: var(--ed-line); }
#root.style-editorial .reading-now-pill { background: var(--ed-accent); color: #ffffff; }
#root.style-editorial .reading-axis-track { background: var(--ed-accent-soft); border-color: var(--ed-line); }
#root.style-editorial .reading-axis-fill { background: linear-gradient(90deg, ${E.accent}55, var(--ed-accent)); }
#root.style-editorial .reading-axis-needle { background: var(--ed-ink); }
#root.style-editorial .reading-tagline { color: var(--ed-ink); }
#root.style-editorial .sub-pill { background: rgba(26, 20, 23, 0.92); border-color: rgba(255, 255, 255, 0.14); color: #f4ecee; box-shadow: 0 12px 30px rgba(26, 20, 23, 0.24); }
#root.style-editorial .sub.on-paper .sub-pill { background: rgba(11, 22, 30, 0.94); border-color: rgba(255, 143, 171, 0.36); }
#root.style-editorial .sub .w { color: #f4ecee; }
</style>
</head>
<body>
<div id="root"${isEditorial ? ' class="style-editorial"' : ""} data-composition-id="main" data-start="0" data-width="${VIDEO_SIZE_16X9.width}" data-height="${VIDEO_SIZE_16X9.height}" data-fps="${fps}" data-duration="${t(effectiveTiming.duration)}">
  ${track0Nodes.join("\n  ")}
  <div class="ls-glow a"></div>
  <div class="ls-glow b"></div>
  <div class="grain"></div>
  <div id="egg-paper-plate"></div>

  <header class="chrome" id="chrome">
    <div class="chrome-row">
      <div class="brand-lock">
        ${inlineLogoSvg("brand-logo", "ls-top")}
        ${BRAND_WORDMARK_INLINE}
        <span class="brand-sep"></span>
        <span class="brand-col"><i></i>${escapeHtml(isEditorial ? `${SITE.subject} 日报 · ${beijingWeekdayZh(spec.date)}` : WECHAT_COLUMN)}</span>
      </div>
      <div class="chrome-date">
        <span class="date-big num-display">${escapeHtml(month ?? "01")}.${escapeHtml(day ?? "01")}</span>
        <span class="vol-pill">VOL.${spec.issueNumber}</span>
      </div>
    </div>
  </header>

  ${beatNodes.join("\n  ")}

  <div id="ls-chapter-bar">
    <div class="ls-ch-badge">${chapters.map((ch, idx) => `<span class="ch-tag${idx === 0 ? " is-first" : ""}"><span class="ch-idx num-display">${pad2(ch.index + 1)}/${pad2(ch.total)}</span><span class="ch-dot">·</span><span class="ch-name">${escapeHtml(ch.label)}</span></span>`).join("")}</div>
    <div class="prog-bar">${chapters.map((ch) => `<div class="prog-seg" style="flex:${Math.max(0.5, ch.end - ch.start).toFixed(2)}"><b></b></div>`).join("")}</div>
    <span class="ls-ch-site">${escapeHtml(spec.site)}</span>
  </div>

  ${subtitleNodes.join("\n  ")}
</div>
<script>
${mode === "preview" ? PREVIEW_GSAP_SHIM : ""}
const D = ${JSON.stringify(timelinePayload).replace(/</g, "\\u003c")};
const tl = gsap.timeline({ paused: true });

// Segmented broadcast chapter scrubber + live chapter pill sync
D.chapters.forEach((ch, idx) => {
  const dur = Math.max(0.1, ch.end - ch.start);
  tl.fromTo("#ls-chapter-bar .prog-seg:nth-child(" + (idx + 1) + ") b", { scaleX: 0 }, { scaleX: 1, duration: dur, ease: "none" }, ch.start);
  const tagSel = "#ls-chapter-bar .ch-tag:nth-child(" + (idx + 1) + ")";
  if (idx === 0) {
    tl.fromTo(tagSel, { opacity: 1, y: 0 }, { opacity: 1, y: 0, duration: 0.01 }, 0);
  } else {
    tl.fromTo(tagSel, { opacity: 0, y: 6 }, { opacity: 1, y: 0, duration: 0.14, ease: "power2.out" }, ch.start);
  }
  if (idx < D.chapters.length - 1) {
    tl.to(tagSel, { opacity: 0, y: -6, duration: 0.12, ease: "power2.in" }, Math.max(ch.start + 0.14, ch.end - 0.12));
  }
});

const lastBeatIdx = D.beats.length - 1;
D.beats.forEach((b) => {
  const sel = "#beat-" + b.idx;
  const dur = Math.max(0.2, b.end - b.start);
  const spokenDur = Math.max(0.4, b.audioEnd - b.audioStart);

  // Inverted mood flip for egg_punchline (syncs both top chrome and bottom chapter scrubber)
  if (b.type === "egg_punchline") {
    const brandColNormal = D.visualStyle === "editorial_plate" ? D.palette.chromeDateNormal : D.palette.chromeNormal;
    tl.fromTo("#egg-paper-plate", { opacity: 0 }, { opacity: 1, duration: 0.18, ease: "power2.out" }, b.start);
    tl.fromTo("#chrome", { color: D.palette.chromeNormal }, { color: D.palette.chromeEgg, duration: 0.18, ease: "power2.out" }, b.start);
    tl.fromTo("#chrome .date-big", { color: D.palette.chromeDateNormal }, { color: D.palette.chromeDateEgg, duration: 0.18, ease: "power2.out" }, b.start);
    tl.fromTo("#chrome .brand-col", { color: brandColNormal }, { color: D.palette.chromeDateEgg, duration: 0.18, ease: "power2.out" }, b.start);
    tl.fromTo("#chrome .vol-pill", { color: D.palette.chromeVolNormal, backgroundColor: D.palette.chromeVolBgNormal, borderColor: D.palette.chromeVolBorderNormal }, { color: D.palette.chromeVolEgg, backgroundColor: D.palette.chromeVolBgEgg, borderColor: D.palette.chromeVolBorderEgg, duration: 0.18, ease: "power2.out" }, b.start);
    tl.fromTo("#ls-chapter-bar .prog-seg", { backgroundColor: D.palette.progBgNormal }, { backgroundColor: D.palette.progBgEgg, duration: 0.18, ease: "power2.out" }, b.start);
    tl.fromTo("#ls-chapter-bar .ch-tag", { color: D.palette.chromeDateNormal }, { color: D.palette.chromeDateEgg, duration: 0.18, ease: "power2.out" }, b.start);
    tl.fromTo("#ls-chapter-bar .ch-name", { color: D.palette.chromeNormal }, { color: D.palette.chromeEgg, duration: 0.18, ease: "power2.out" }, b.start);
    tl.fromTo("#ls-chapter-bar .ls-ch-site", { color: D.palette.chromeVolNormal }, { color: D.palette.chromeVolEgg, duration: 0.18, ease: "power2.out" }, b.start);
    if (b.idx < lastBeatIdx) {
      tl.to("#egg-paper-plate", { opacity: 0, duration: 0.2, ease: "power2.in" }, b.end - 0.2);
      tl.to("#chrome", { color: D.palette.chromeNormal, duration: 0.2, ease: "power2.in" }, b.end - 0.2);
      tl.to("#chrome .date-big", { color: D.palette.chromeDateNormal, duration: 0.2, ease: "power2.in" }, b.end - 0.2);
      tl.to("#chrome .brand-col", { color: brandColNormal, duration: 0.2, ease: "power2.in" }, b.end - 0.2);
      tl.to("#chrome .vol-pill", { color: D.palette.chromeVolNormal, backgroundColor: D.palette.chromeVolBgNormal, borderColor: D.palette.chromeVolBorderNormal, duration: 0.2, ease: "power2.in" }, b.end - 0.2);
      tl.to("#ls-chapter-bar .prog-seg", { backgroundColor: D.palette.progBgNormal, duration: 0.2, ease: "power2.in" }, b.end - 0.2);
      tl.to("#ls-chapter-bar .ch-tag", { color: D.palette.chromeDateNormal, duration: 0.2, ease: "power2.in" }, b.end - 0.2);
      tl.to("#ls-chapter-bar .ch-name", { color: D.palette.chromeNormal, duration: 0.2, ease: "power2.in" }, b.end - 0.2);
      tl.to("#ls-chapter-bar .ls-ch-site", { color: D.palette.chromeVolNormal, duration: 0.2, ease: "power2.in" }, b.end - 0.2);
    }
  }

  // Stage entrance & exit (Frame 0 on beat 0 is bold & fully visible!)
  if (b.idx > 0) {
    tl.fromTo(sel + " .ls-stage", { y: 28, opacity: 0 }, { y: 0, opacity: 1, duration: 0.30, ease: "expo.out" }, b.start);
    if (b.idx < lastBeatIdx) tl.to(sel + " .ls-stage", { y: -22, opacity: 0, duration: 0.20, ease: "power2.in" }, b.end - 0.20);
  } else if (b.idx < lastBeatIdx) {
    tl.fromTo(sel + " .ls-stage", { y: 0, opacity: 1 }, { y: -26, opacity: 0, duration: 0.20, ease: "power2.in" }, b.end - 0.20);
  }

  // Subtle Ken Burns motion on framed plates & hero photos
  tl.fromTo(sel + " .ls-hook-bg", { scale: 1.0 }, { scale: 1.07, duration: dur, ease: "none" }, b.start);
  tl.fromTo(sel + " .ls-media-img", { scale: 1.0 }, { scale: 1.07, duration: dur, ease: "none" }, b.start);

  // Beat-specific kinetic micro-choreography
  if (b.type === "kpi_metric") {
    const valEl = document.querySelector(sel + " .kpi-value[data-count-raw]");
    if (valEl) {
      const raw = valEl.getAttribute("data-count-raw") || "";
      const match = raw.match(/^([^0-9.-]*)([0-9.,]+)(.*)$/);
      if (match) {
        const prefix = match[1] || "";
        const numStr = match[2] || "0";
        const suffix = match[3] || "";
        const target = parseFloat(numStr.replace(/,/g, ""));
        const dec = numStr.includes(".") ? numStr.split(".")[1].length : 0;
        const counter = { v: 0 };
        if (Number.isFinite(target)) {
          tl.fromTo(counter, { v: 0 }, {
            v: target, duration: 0.65, ease: "expo.out",
            onUpdate: () => {
              const formatted = dec > 0 ? counter.v.toFixed(dec) : Math.round(counter.v).toLocaleString("en-US");
              valEl.textContent = prefix + formatted + suffix;
            },
          }, b.start + 0.08);
        }
      }
    }
    tl.fromTo(sel + " .chart-line", { strokeDashoffset: 100 }, { strokeDashoffset: 0, duration: 0.72, ease: "power2.out" }, b.start + 0.14);
    tl.fromTo(sel + " .chart-bar", { scaleY: 0 }, { scaleY: 1, duration: 0.48, ease: "power3.out", stagger: 0.05 }, b.start + 0.12);
  } else if (b.type === "comparison_split") {
    tl.fromTo(sel + " .cmp-before", { y: 18, opacity: 0 }, { y: 0, opacity: 1, duration: 0.30, ease: "power3.out" }, b.start + 0.06);
    tl.fromTo(sel + " .cmp-after", { y: 24, opacity: 0 }, { y: 0, opacity: 1, duration: 0.34, ease: "expo.out" }, b.start + 0.26);
  } else if (b.type === "whats_next") {
    const items = document.querySelectorAll(sel + " .next-item");
    items.forEach((el, j) => {
      const at = b.audioStart + (j / Math.max(1, items.length)) * spokenDur * 0.65;
      tl.fromTo(el, { x: -28, opacity: 0 }, { x: 0, opacity: 1, duration: 0.34, ease: "expo.out" }, at);
    });
  } else if (b.type === "egg_punchline") {
    tl.fromTo(sel + " .egg-stamp", { scale: 2.1, rotation: -14, opacity: 0 }, { scale: 1, rotation: -5, opacity: 1, duration: 0.40, ease: "back.out(2.2)" }, b.start + 0.04);
    tl.fromTo(sel + " .ls-polaroid", { y: 30, rotation: 0, opacity: 0 }, { y: 0, rotation: 1.4, opacity: 1, duration: 0.46, ease: "back.out(1.6)" }, b.start + 0.20);
  } else if (b.type === "closing_cta") {
    tl.fromTo(sel + " .ls-debate", { y: 20, opacity: 0 }, { y: 0, opacity: 1, duration: 0.36, ease: "expo.out" }, b.start + 0.06);
    tl.fromTo(sel + " .reading-card", { y: 22, opacity: 0 }, { y: 0, opacity: 1, duration: 0.40, ease: "expo.out" }, b.start + 0.16);
    tl.fromTo(sel + " .ls-bridge", { y: 18, opacity: 0 }, { y: 0, opacity: 1, duration: 0.38, ease: "power3.out" }, b.start + 0.24);
  }
});

// Track 4: Landscape lower-third 3-state broadcast subtitles
D.subtitles.forEach((sub, k) => {
  const el = "#sub-" + k;
  const words = document.querySelectorAll(el + " .w");
  tl.fromTo(el + " .sub-pill", { y: 10, opacity: 0 }, { y: 0, opacity: 1, duration: 0.14, ease: "power2.out" }, sub.start);
  sub.words.forEach((w, j) => {
    const node = words[j];
    if (!node) return;
    if (w.hl) {
      tl.fromTo(node,
        { scale: 1, y: 0, color: D.palette.subUpcoming, backgroundColor: "rgba(0,0,0,0)", borderBottomColor: "rgba(0,0,0,0)" },
        { scale: 1.07, y: -2, color: D.palette.subKw, backgroundColor: D.palette.subKwBg, borderBottomColor: D.palette.subKw, duration: 0.14, ease: "back.out(2.4)" },
        w.at,
      );
      tl.to(node, { scale: 1, y: 0, color: D.palette.subKwSettled, duration: 0.14, ease: "power2.out" }, Math.max(w.at + 0.16, w.end));
    } else {
      tl.fromTo(node,
        { scale: 1, y: 0, color: D.palette.subUpcoming },
        { scale: 1.05, y: -2, color: D.palette.subActive, duration: 0.12, ease: "back.out(2.2)" },
        w.at,
      );
      tl.to(node, { scale: 1, y: 0, color: "#ffffff", duration: 0.12, ease: "power2.out" }, Math.max(w.at + 0.14, w.end));
    }
  });
});

window.__timelines = window.__timelines || {};
window.__timelines["main"] = tl;
const syncClipsGlobal = () => {
  const now = tl.time();
  document.querySelectorAll(".clip[data-start]").forEach((el) => {
    const s = Number(el.getAttribute("data-start") || 0);
    const d = Number(el.getAttribute("data-duration") || 0);
    const isSub = el.classList.contains("sub");
    el.style.visibility = now >= s && (isSub ? now < s + d : now < s + d + 0.02) ? "visible" : "hidden";
  });
};
window.__hfSeek = (sec) => {
  tl.pause();
  tl.seek(Math.max(0, Math.min(Number(sec) || 0, D.duration)));
  syncClipsGlobal();
};

if (D.mode === "preview") {
  tl.seek(0.01);
  syncClipsGlobal();
  const emitState = () => {
    const now = tl.time();
    const bi = D.beats.findIndex((b) => now >= b.start && now < b.end);
    window.parent?.postMessage({
      type: "hf-preview-time",
      time: now,
      duration: D.duration,
      playing: !tl.paused(),
      beatIndex: bi >= 0 ? bi : Math.max(0, D.beats.length - 1),
    }, "*");
  };
  setInterval(() => { syncClipsGlobal(); emitState(); }, 80);
  window.addEventListener("message", (ev) => {
    const msg = ev.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "play") tl.play();
    else if (msg.type === "pause") tl.pause();
    else if (msg.type === "seek" && typeof msg.time === "number") { tl.pause(); tl.seek(Math.max(0, Math.min(msg.time, D.duration))); syncClipsGlobal(); }
    else if (msg.type === "setRate" && typeof msg.rate === "number") tl.timeScale(msg.rate);
    emitState();
  });
}
</script>
</body>
</html>
`;
}

function renderCover16x9Internal(spec: WechatVideoRenderSpec, options: CoverRenderOptions): string {
  const visualStyle = resolveVisualStyle(spec, options.visualStyle);
  const isEditorial = visualStyle === "editorial_plate";
  const C = broadcastPalette(spec.theme);
  const E = resolveEditorialPalette(spec);
  const cover = spec.cover;
  const [, month, day] = spec.date.split("-");
  const plateSrc = options.plateSrc ?? options.coverAsset?.src ?? spec.plate?.imageUrl ?? null;
  const hlWords = cover.highlightWord ? [cover.highlightWord] : [];
  const headlineHtml = cover.headlineLines?.length === 2
    ? cover.headlineLines.map((line) => `<span class="cov-line">${renderWordSafeHtml(line, { highlightWords: hlWords })}</span>`).join("")
    : renderWordSafeHtml(cover.hookHeadline, { highlightWords: hlWords });
  const hSize = fitFontSize(cover.hookHeadline, [[12, 108], [16, 98], [22, 86]], 76);

  // Extract a crisp punchy hook stat badge (readable even at 320px YouTube/B站 thumbnails!)
  const metricBeat = spec.beats.find((b) => b.type === "kpi_metric" && b.metric) ?? spec.beats[0];
  const statFromHeadline = cover.hookHeadline.match(/([$¥€£]\d[\d.,]*[KMBTkmb亿万]*|\d[\d.,]*(?:%|×|倍|GB|TB|K|M|B|亿|万))/u)?.[1];
  const heroBadge = statFromHeadline || metricBeat?.metric?.value || `NO.${spec.issueNumber}`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=${VIDEO_SIZE_16X9.width}, height=${VIDEO_SIZE_16X9.height}">
<title>${escapeHtml(WECHAT_COLUMN)} 封面 16:9 · ${escapeHtml(spec.date)}</title>
<style>
${fontFaceCss(options.fonts)}
:root {
  --obsidian: ${C.obsidian};
  --ink: ${C.ink};
  --dim: ${C.dim};
  --heat: ${C.heat};
  --gold: ${C.gold};
  --brass: ${C.brass};
  --ed-paper: ${E.paperBg};
  --ed-panel: ${E.panelBg};
  --ed-ink: ${E.ink};
  --ed-muted: ${E.inkMuted};
  --ed-accent: ${E.accent};
  --ed-accent-soft: ${E.accentSoft};
  --sky-dark: ${E.skyDark};
  --sky-ink: ${E.skyInk};
  --ed-line: ${E.line};
  --font-sans: "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  --font-serif-zh: "Editorial Serif SC", "Songti SC", "Noto Serif SC", "STSong", Georgia, serif;
  --font-num: "Big Shoulders Display", "Noto Sans SC", sans-serif;
  --font-mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; font-family: var(--font-sans); -webkit-font-smoothing: antialiased; }
#root {
  position: relative; width: ${VIDEO_SIZE_16X9.width}px; height: ${VIDEO_SIZE_16X9.height}px; overflow: hidden;
  display: flex; align-items: stretch; padding: 64px 72px; gap: 52px;
  background: ${isEditorial
    ? `radial-gradient(circle at 86% 14%, ${E.accentSoft}aa 0%, transparent 48%), radial-gradient(circle at 12% 86%, ${E.accentSoft}66 0%, transparent 46%), var(--ed-paper)`
    : `radial-gradient(circle at 80% 20%, ${C.heat}34 0%, transparent 52%), radial-gradient(circle at 16% 84%, ${C.brass}26 0%, transparent 52%), var(--obsidian)`};
  color: ${isEditorial ? "var(--ed-ink)" : "var(--ink)"};
}
.cov-grain { position: absolute; inset: 0; opacity: ${isEditorial ? "0.02" : "0.03"}; pointer-events: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='180' height='180' filter='url(%23n)'/%3E%3C/svg%3E"); }
.num-display { font-family: var(--font-num); font-weight: 800; font-variant-numeric: tabular-nums; }
.tk { display: inline-block; }
.tk.hl {
  color: ${isEditorial ? "var(--ed-accent)" : "var(--gold)"};
  box-shadow: inset 0 -18px 0 ${isEditorial ? `${E.accent}32` : `${C.heat}66`};
  border-radius: 6px; padding: 0 4px;
}
${BRAND_WORDMARK_CSS}
${isEditorial ? `.wordmark-slash { color: #b8842a; background: linear-gradient(160deg, #e0b354 8%, #bc862a 56%, #8c5e14 100%); -webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent; }` : ""}

.cov16-left { position: relative; z-index: 4; width: 832px; flex-shrink: 0; display: flex; flex-direction: column; justify-content: space-between; padding: 8px 0; }
.cov16-top { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.cov16-brand { display: flex; align-items: center; gap: 16px; }
.cov16-logo { width: 58px; height: 58px; border-radius: 14px; box-shadow: 0 8px 22px rgba(0,0,0,0.28); }
.cov16-brand .brand-wordmark-text { font-size: 56px; color: ${isEditorial ? "var(--ed-ink)" : "var(--ink)"}; }
.cov16-issue { font-family: var(--font-mono); font-size: 24px; font-weight: 700; letter-spacing: 0.08em; padding: 8px 18px; border-radius: 10px;
  background: ${isEditorial ? "var(--ed-panel)" : "rgba(255,217,160,0.12)"};
  border: 1.5px solid ${isEditorial ? "var(--ed-line)" : "rgba(255,217,160,0.26)"};
  color: ${isEditorial ? "var(--ed-accent)" : "var(--gold)"}; }

.cov16-pills { margin-top: 34px; display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
.cov16-eyebrow { padding: 10px 24px; border-radius: 999px; font-size: 30px; font-weight: 700; letter-spacing: 2px;
  background: ${isEditorial ? "var(--ed-accent)" : "var(--heat)"}; color: ${isEditorial ? "#ffffff" : "#120c08"}; }
.cov16-stat { padding: 8px 22px; border-radius: 14px; font-size: 46px; line-height: 1;
  background: ${isEditorial ? "var(--ed-accent-soft)" : "rgba(255,217,160,0.14)"};
  border: 1.5px solid ${isEditorial ? "var(--ed-line)" : "rgba(255,217,160,0.34)"};
  color: ${isEditorial ? "var(--ed-accent)" : "var(--gold)"}; }

.cov16-meta { margin-top: 28px; font-family: var(--font-mono); font-size: 25px; font-weight: 600; letter-spacing: 0.07em;
  color: ${isEditorial ? "var(--ed-accent)" : "var(--brass)"}; }
.cov16-headline { margin: 18px 0 0; font-family: ${isEditorial ? "var(--font-serif-zh)" : "var(--font-sans)"}; font-weight: 900;
  line-height: 1.24; letter-spacing: 0.01em; color: ${isEditorial ? "var(--ed-ink)" : "var(--ink)"}; text-wrap: balance;
  flex: 1; display: flex; flex-direction: column; justify-content: center; }
.cov-line { display: block; }

.cov16-teaser { margin-top: 24px; padding-top: 24px; border-top: 2px solid ${isEditorial ? "var(--ed-line)" : "rgba(255,217,160,0.24)"};
  display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.cov16-teaser-text { font-size: 26px; font-weight: 700; color: ${isEditorial ? "var(--ed-muted)" : "var(--gold)"}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cov16-site { font-family: var(--font-mono); font-size: 25px; font-weight: 700; color: ${isEditorial ? "var(--ed-accent)" : "var(--dim)"}; white-space: nowrap; }

.cov16-right { position: relative; z-index: 4; flex: 1; border-radius: 32px; overflow: hidden;
  border: 2px solid ${isEditorial ? "var(--ed-line)" : "rgba(255,217,160,0.28)"};
  background: var(--sky-dark); box-shadow: 0 28px 72px rgba(26,20,23,0.20); }
.cov16-plate { width: 100%; height: 100%; object-fit: cover; object-position: 22% 44%; display: block; }
.cov16-scrim { position: absolute; inset: 0; pointer-events: none;
  background: linear-gradient(180deg, rgba(12,18,24,0.16) 0%, transparent 35%, rgba(12,18,24,0.34) 100%); }
.cov16-plate-tag { position: absolute; right: 26px; top: 26px; padding: 9px 20px; border-radius: 999px;
  background: rgba(18,44,55,0.84); border: 1px solid rgba(255,255,255,0.28); color: #f8fafc;
  font-family: var(--font-mono); font-size: 21px; font-weight: 700; letter-spacing: 2px; }
.cov16-plate-cap { position: absolute; left: 26px; bottom: 24px; padding: 9px 20px; border-radius: 12px;
  background: rgba(12,18,24,0.78); border: 1px solid rgba(255,255,255,0.20); color: #f4f7fa;
  font-size: 22px; font-weight: 600; letter-spacing: 1px; }
.cov16-fallback { width: 100%; height: 100%; padding: 48px; display: flex; flex-direction: column; justify-content: flex-end;
  background: linear-gradient(145deg, var(--sky-dark) 0%, ${isEditorial ? "var(--ed-accent)" : "var(--heat)"} 100%); color: #ffffff; }
.cov16-fallback b { font-size: 240px; line-height: 0.84; opacity: 0.26; }
.cov16-fallback span { font-family: var(--font-mono); font-size: 28px; letter-spacing: 3px; opacity: 0.88; }
</style>
</head>
<body>
<div id="root"${isEditorial ? ' class="style-editorial"' : ""} data-composition-id="cover" data-no-timeline data-start="0" data-width="${VIDEO_SIZE_16X9.width}" data-height="${VIDEO_SIZE_16X9.height}" data-fps="30" data-duration="0.034">
  <div class="cov-grain"></div>
  <section class="cov16-left">
    <div class="cov16-top">
      <div class="cov16-brand">
        ${inlineLogoSvg("cov16-logo", "cov16")}
        ${BRAND_WORDMARK_INLINE}
      </div>
      <span class="cov16-issue">${escapeHtml(month ?? "01")}.${escapeHtml(day ?? "01")} · VOL.${spec.issueNumber}</span>
    </div>

    <div class="cov16-pills">
      <span class="cov16-eyebrow">${escapeHtml(cover.eyebrow || "今日头条")}</span>
      <span class="cov16-stat num-display">${escapeHtml(heroBadge)}</span>
    </div>

    <div class="cov16-meta">${escapeHtml(editorialIssueKicker(spec.date, spec.issueNumber))}</div>
    <h1 class="cov16-headline" style="font-size:${hSize}px">${headlineHtml}</h1>

    <footer class="cov16-teaser">
      <span class="cov16-teaser-text">${escapeHtml(cover.teaserStrip)}</span>
      <span class="cov16-site">${escapeHtml(spec.site)} →</span>
    </footer>
  </section>

  <aside class="cov16-right">
    ${plateSrc
      ? `<img class="cov16-plate" src="${escapeHtml(plateSrc)}" alt="">`
      : `<div class="cov16-fallback"><b class="num-display">${escapeHtml(month ?? "01")}.${escapeHtml(day ?? "01")}</b><span>${escapeHtml(spec.plate?.title || "DAILY OBSERVATORY PLATE")}</span></div>`}
    <div class="cov16-scrim"></div>
    <span class="cov16-plate-tag">${escapeHtml(EDITION_TIMES.daily)} BEIJING</span>
    ${spec.plate?.title ? `<span class="cov16-plate-cap">${escapeHtml(spec.plate.title)}</span>` : ""}
  </aside>
</div>
</body>
</html>
`;
}

/** Convenience wrapper rendering native 16:9 (1920×1080) landscape editorial broadcast composition. */
export function renderVideoComposition16x9Html(
  spec: WechatVideoRenderSpec,
  timing: VideoCutTiming,
  options: Omit<VideoCompositionOptions, "aspect">,
): string {
  return renderVideoCompositionHtml(spec, timing, { ...options, aspect: "16:9" });
}

/** Convenience wrapper rendering native 16:9 (1920×1080) YouTube / Bilibili / X landscape cover thumbnail. */
export function renderCover16x9Html(
  spec: WechatVideoRenderSpec,
  options: Omit<CoverRenderOptions, "aspect">,
): string {
  return renderCoverHtml(spec, { ...options, aspect: "16:9" });
}
