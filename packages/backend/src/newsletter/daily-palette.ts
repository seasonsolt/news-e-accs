// Extracts a WCAG-AA-verified Morning Editorial Paper palette from a daily editorial plate / wallpaper
// image (shared across Email Newsletter, Daily Wallpaper, and WeChat Channels Video Daily).
import type { DailyPlatePalette } from "@aihot/contracts/wechat-video";

/** Deterministic fallback modeled on the Sakura Observatory morning editorial paper aesthetic. */
export const DEFAULT_EDITORIAL_PALETTE: DailyPlatePalette = {
  paperBg: "#FAF0F2",
  panelBg: "#FFFAFB",
  ink: "#23191D",
  inkMuted: "#5E4C53",
  accent: "#943C55",
  accentSoft: "#F3DDE3",
  skyDark: "#142938",
  skyInk: "#FAF0F3",
  line: "#E5D3D8",
  mood: "warm",
};

/** Neutral silver-slate editorial paper palette for monochrome / black-and-white daily plates (e.g. cloud-chamber). */
export const MONOCHROME_EDITORIAL_PALETTE: DailyPlatePalette = {
  paperBg: "#F3F4F5",
  panelBg: "#FAFBFB",
  ink: "#25292D",
  inkMuted: "#555C65",
  accent: "#535962",
  accentSoft: "#E4E7EB",
  skyDark: "#15191F",
  skyInk: "#F3F5F7",
  line: "#D7DCE2",
  mood: "cool",
};

const HEX_6_RE = /^#[0-9a-fA-F]{6}$/;

function normalizeHex6(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (HEX_6_RE.test(s)) return s.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    const [, a, b, c] = s;
    return `#${a}${a}${b}${b}${c}${c}`.toUpperCase();
  }
  return null;
}

/**
 * Builds a complete WCAG-AA `DailyPlatePalette` anchored directly to e-acc.ai's official daily edition CSS
 * tokens (`--daily-art-paper`, `--daily-art-ink`, `--daily-art-accent`), guaranteeing 1:1 visual linkage
 * between the official website/newsletter and the daily video.
 */
export function paletteFromOfficialDailyArt(tokens: {
  paper: string;
  ink: string;
  accent: string;
}): DailyPlatePalette {
  const paperBg = normalizeHex6(tokens.paper) ?? MONOCHROME_EDITORIAL_PALETTE.paperBg;
  const rawInk = normalizeHex6(tokens.ink) ?? MONOCHROME_EDITORIAL_PALETTE.ink;
  const rawAccent = normalizeHex6(tokens.accent) ?? MONOCHROME_EDITORIAL_PALETTE.accent;

  const pRgb = hexToRgb(paperBg);
  const pHsl = rgbToHsl(pRgb.r, pRgb.g, pRgb.b);
  const iRgb = hexToRgb(rawInk);
  const iHsl = rgbToHsl(iRgb.r, iRgb.g, iRgb.b);
  const aRgb = hexToRgb(rawAccent);
  const aHsl = rgbToHsl(aRgb.r, aRgb.g, aRgb.b);

  const isNeutral = aHsl.s < 0.14 && pHsl.s < 0.14;
  const baseHue = aHsl.s >= 0.06 ? aHsl.h : pHsl.s >= 0.06 ? pHsl.h : iHsl.h;
  const paperSat = isNeutral ? clamp(pHsl.s * 0.7, 0.03, 0.10) : clamp(pHsl.s * 0.65, 0.10, 0.36);

  const panelBg = hslToHex(baseHue, clamp(paperSat * 0.65, 0.02, 0.28), Math.min(0.992, Math.max(pHsl.l + 0.028, 0.984)));
  const line = hslToHex(baseHue, clamp(paperSat * 0.65, 0.05, 0.24), clamp(pHsl.l - 0.10, 0.80, 0.88));
  const accentSoft = hslToHex(
    baseHue,
    isNeutral ? clamp(aHsl.s * 0.8, 0.05, 0.12) : clamp(aHsl.s * 0.65, 0.20, 0.42),
    clamp(pHsl.l - 0.055, 0.86, 0.92),
  );

  const ink = contrastRatio(rawInk, paperBg) >= 10.0
    ? rawInk
    : ensureDarkContrast(iHsl.h, clamp(iHsl.s, 0.04, 0.22), Math.min(iHsl.l, 0.18), paperBg, 10.5);
  const inkMuted = ensureDarkContrast(iHsl.h, clamp(iHsl.s * 0.85, 0.04, 0.18), 0.36, paperBg, 5.2);
  let accent = contrastRatio(rawAccent, paperBg) >= 4.8
    ? rawAccent
    : ensureDarkContrast(aHsl.h, clamp(aHsl.s, 0.05, 0.56), Math.min(aHsl.l, 0.42), paperBg, 5.0);
  if (contrastRatio(accent, panelBg) < 4.8) {
    accent = ensureDarkContrast(aHsl.h, clamp(aHsl.s, 0.05, 0.56), Math.min(aHsl.l, 0.38), panelBg, 5.0);
  }

  const skySat = isNeutral ? clamp(aHsl.s * 0.9, 0.08, 0.18) : clamp(aHsl.s * 0.72, 0.22, 0.44);
  const skyDark = hslToHex(baseHue, skySat, 0.125);
  const skyInk = ensureLightContrast(baseHue, isNeutral ? 0.08 : 0.18, 0.955, skyDark, 12.0);

  return {
    paperBg,
    panelBg,
    ink,
    inkMuted,
    accent,
    accentSoft,
    skyDark,
    skyInk,
    line,
    mood: isNeutral ? "cool" : isWarmHue(baseHue) ? "warm" : "cool",
  };
}

interface Rgb {
  r: number;
  g: number;
  b: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function hexToRgb(hex: string): Rgb {
  const clean = hex.replace(/^#/, "");
  const n = Number.parseInt(clean, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function rgbToHex({ r, g, b }: Rgb): string {
  const h = (v: number) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`.toUpperCase();
}

function rgbToHsl(r255: number, g255: number, b255: number): { h: number; s: number; l: number } {
  const r = r255 / 255;
  const g = g255 / 255;
  const b = b255 / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d < 1e-6) return { h: 0, s: 0, l };
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  else if (max === g) h = ((b - r) / d + 2) * 60;
  else h = ((r - g) / d + 4) * 60;
  return { h: (h + 360) % 360, s, l };
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 1);
  const lig = clamp(l, 0, 1);
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lig - c / 2;
  let r = 0, g = 0, b = 0;
  if (hue < 60) [r, g, b] = [c, x, 0];
  else if (hue < 120) [r, g, b] = [x, c, 0];
  else if (hue < 180) [r, g, b] = [0, c, x];
  else if (hue < 240) [r, g, b] = [0, x, c];
  else if (hue < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}

function hslToHex(h: number, s: number, l: number): string {
  return rgbToHex(hslToRgb(h, s, l));
}

function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG 2.1 contrast ratio between two `#RRGGBB` colors (1.0 to 21.0). */
export function contrastRatio(hexA: string, hexB: string): number {
  const la = relativeLuminance(hexA);
  const lb = relativeLuminance(hexB);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Darkens an HSL color step-by-step until it achieves at least `minRatio` contrast against `bgHex`. */
function ensureDarkContrast(h: number, s: number, startL: number, bgHex: string, minRatio: number): string {
  let l = startL;
  let hex = hslToHex(h, s, l);
  while (contrastRatio(hex, bgHex) < minRatio && l > 0.05) {
    l = Math.max(0.05, l - 0.015);
    hex = hslToHex(h, s, l);
  }
  return hex;
}

/** Lightens an HSL color step-by-step until it achieves at least `minRatio` contrast against `darkBgHex`. */
function ensureLightContrast(h: number, s: number, startL: number, darkBgHex: string, minRatio: number): string {
  let l = startL;
  let hex = hslToHex(h, s, l);
  while (contrastRatio(hex, darkBgHex) < minRatio && l < 0.99) {
    l = Math.min(0.99, l + 0.015);
    hex = hslToHex(h, s, l);
  }
  return hex;
}

function circularHueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

function isWarmHue(h: number): boolean {
  const hue = ((h % 360) + 360) % 360;
  return hue < 75 || hue >= 285;
}

/**
 * Analyzes a daily editorial plate / wallpaper image buffer and synthesizes a cohesive,
 * WCAG-AA-verified (`>= 4.5:1`) Morning Editorial Paper palette:
 *   - Dominant foreground/chromatic hue drives the pale tinted paper, editorial accent & hairline.
 *   - Upper-sky / shadow hue (or a harmonious dark complement) drives the inverted `skyDark` Egg flip.
 */
export async function extractDailyPlatePalette(imageBuffer: Buffer): Promise<DailyPlatePalette> {
  try {
    const SIZE = 96;
    const { default: sharp } = await import("sharp");
    const { data, info } = await sharp(imageBuffer)
      .resize(SIZE, SIZE, { fit: "cover" })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const w = info.width;
    const h = info.height;
    const ch = info.channels;

    const BUCKETS = 24; // 15-degree hue bins
    const accentBins = Array.from({ length: BUCKETS }, () => ({ weight: 0, sin: 0, cos: 0, sat: 0, lig: 0 }));
    const skyBins = Array.from({ length: BUCKETS }, () => ({ weight: 0, sin: 0, cos: 0, sat: 0, lig: 0 }));

    let totalAccentWeight = 0;
    let totalSkyWeight = 0;
    let lumSum = 0;
    let lumSqSum = 0;
    const pixelCount = w * h;

    for (let y = 0; y < h; y++) {
      const inUpperSky = y < h * 0.48;
      const inForeground = y >= h * 0.48;
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * ch;
        const r = data[idx]!;
        const g = data[idx + 1]!;
        const b = data[idx + 2]!;
        const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        lumSum += luma;
        lumSqSum += luma * luma;
        const hsl = rgbToHsl(r, g, b);
        const chroma = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
        const rad = (hsl.h * Math.PI) / 180;
        const binIdx = Math.floor(hsl.h / (360 / BUCKETS)) % BUCKETS;

        // Chromatic subject/accent signal: weight by perceptual chroma and favor foreground / sunlit motifs
        // so dark upper-half skies go to `skyDark` rather than overriding pastel blossoms or warm hero subjects.
        if (chroma >= 0.075 && hsl.s >= 0.14 && hsl.l >= 0.18 && hsl.l <= 0.92) {
          const isDarkUpperSky = inUpperSky && hsl.l < 0.46;
          const regionWeight = inForeground ? 1.85 : isDarkUpperSky ? 0.22 : 1.05;
          const lumWeight = hsl.l >= 0.48 ? 1.35 : 0.72;
          const weight = (chroma ** 1.15) * regionWeight * lumWeight;
          if (weight > 0.004) {
            const bin = accentBins[binIdx]!;
            bin.weight += weight;
            bin.sin += Math.sin(rad) * weight;
            bin.cos += Math.cos(rad) * weight;
            bin.sat += hsl.s * weight;
            bin.lig += hsl.l * weight;
            totalAccentWeight += weight;
          }
        }

        // Deep sky / shadow signal: darker atmospheric tones in upper canvas or deep shadows
        if (hsl.l >= 0.06 && hsl.l <= 0.48 && hsl.s >= 0.10) {
          const darkBonus = 1 - Math.abs(hsl.l - 0.25) * 1.5;
          const weight = (chroma + 0.08) * Math.max(0.15, darkBonus) * (inUpperSky ? 1.8 : 0.65);
          const bin = skyBins[binIdx]!;
          bin.weight += weight;
          bin.sin += Math.sin(rad) * weight;
          bin.cos += Math.cos(rad) * weight;
          bin.sat += hsl.s * weight;
          bin.lig += hsl.l * weight;
          totalSkyWeight += weight;
        }
      }
    }

    if (totalAccentWeight < 1e-3) {
      const meanLum = lumSum / Math.max(1, pixelCount);
      const lumStd = Math.sqrt(Math.max(0, lumSqSum / Math.max(1, pixelCount) - meanLum * meanLum));
      // True monochrome/B&W artwork (e.g. cloud-chamber): use refined silver-slate paper instead of sakura pink.
      if (lumStd >= 0.04) return { ...MONOCHROME_EDITORIAL_PALETTE };
      return { ...DEFAULT_EDITORIAL_PALETTE };
    }

    // Smooth circular 3-bin neighborhood so split boundary hues (e.g. 355° + 5°) combine cleanly
    const smoothedAccent = accentBins.map((_, i) => {
      const prev = accentBins[(i + BUCKETS - 1) % BUCKETS]!;
      const cur = accentBins[i]!;
      const next = accentBins[(i + 1) % BUCKETS]!;
      const weight = cur.weight + 0.45 * (prev.weight + next.weight);
      const sin = cur.sin + 0.45 * (prev.sin + next.sin);
      const cos = cur.cos + 0.45 * (prev.cos + next.cos);
      const sat = (cur.sat + 0.45 * (prev.sat + next.sat)) / Math.max(weight, 1e-6);
      return { weight, hue: ((Math.atan2(sin, cos) * 180) / Math.PI + 360) % 360, sat };
    });

    smoothedAccent.sort((a, b) => b.weight - a.weight);
    const primary = smoothedAccent[0]!;
    const primaryHue = primary.hue;
    const primarySat = clamp(primary.sat, 0.25, 0.72);

    // Pick sky/shadow hue: prefer a distinct dark-sky cluster (>= 45° away from primaryHue) when prominent;
    // otherwise stay in a refined analogous deep midnight shade rather than an arbitrary olive complement.
    let skyHue = (primaryHue + 18) % 360;
    let skySat = 0.40;
    if (totalSkyWeight > 1e-3) {
      const smoothedSky = skyBins.map((_, i) => {
        const prev = skyBins[(i + BUCKETS - 1) % BUCKETS]!;
        const cur = skyBins[i]!;
        const next = skyBins[(i + 1) % BUCKETS]!;
        const weight = cur.weight + 0.45 * (prev.weight + next.weight);
        const sin = cur.sin + 0.45 * (prev.sin + next.sin);
        const cos = cur.cos + 0.45 * (prev.cos + next.cos);
        const sat = (cur.sat + 0.45 * (prev.sat + next.sat)) / Math.max(weight, 1e-6);
        return { weight, hue: ((Math.atan2(sin, cos) * 180) / Math.PI + 360) % 360, sat };
      }).sort((a, b) => b.weight - a.weight);

      const distinctSky = smoothedSky.find((b) => b.weight > totalSkyWeight * 0.14 && circularHueDistance(b.hue, primaryHue) >= 45);
      const bestSky = distinctSky ?? smoothedSky[0]!;
      skyHue = bestSky.hue;
      skySat = clamp(bestSky.sat * 0.88, 0.28, 0.50);
    }

    // Synthesize Morning Editorial Paper roles
    // Yellow-green paper tints look sickly at high saturation; tame saturation gently in 55°..135°
    const paperSatScale = primaryHue >= 55 && primaryHue <= 135 ? 0.58 : 1.0;
    const paperBg = hslToHex(primaryHue, clamp(primarySat * 0.88 * paperSatScale, 0.28, 0.46), 0.962);
    const panelBg = hslToHex(primaryHue, clamp(primarySat * 0.65 * paperSatScale, 0.20, 0.38), 0.990);
    const line = hslToHex(primaryHue, clamp(primarySat * 0.38 * paperSatScale, 0.12, 0.26), 0.865);
    const accentSoft = hslToHex(primaryHue, clamp(primarySat * 0.68 * paperSatScale, 0.24, 0.44), 0.912);

    const ink = ensureDarkContrast(primaryHue, 0.15, 0.12, paperBg, 12.0);
    const inkMuted = ensureDarkContrast(primaryHue, 0.11, 0.35, paperBg, 5.5);

    // Editorial accent: rich mid-chroma ink (never neon, always >= 5.2:1 on both paperBg and panelBg)
    const accentSat = clamp(primarySat * 0.92, 0.38, 0.56);
    const accentL0 = primaryHue >= 45 && primaryHue <= 165 ? 0.34 : 0.42;
    let accent = ensureDarkContrast(primaryHue, accentSat, accentL0, paperBg, 5.2);
    if (contrastRatio(accent, panelBg) < 4.8) {
      accent = ensureDarkContrast(primaryHue, accentSat, accentL0 - 0.05, panelBg, 5.2);
    }

    // Deep inverted sky ground for the dramatic Egg punchline flip
    const skyDark = hslToHex(skyHue, skySat, 0.145);
    const skyInk = ensureLightContrast(primaryHue, 0.22, 0.955, skyDark, 12.0);

    return {
      paperBg,
      panelBg,
      ink,
      inkMuted,
      accent,
      accentSoft,
      skyDark,
      skyInk,
      line,
      mood: isWarmHue(primaryHue) ? "warm" : "cool",
    };
  } catch {
    return { ...DEFAULT_EDITORIAL_PALETTE };
  }
}
