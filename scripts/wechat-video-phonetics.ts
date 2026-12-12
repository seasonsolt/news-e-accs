// Deterministic ZH+EN tech pronunciation normalizer, Display<->Spoken span bridge for Forced Alignment,
// expanded canonical ASR equivalence verifier, and ElevenLabs W3C PLS dictionary builder.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LEXICON_PATH = path.resolve(HERE, "../industry/tts-lexicon.json");

export interface LexiconEntry {
  spoken: string;
  fallbackSpoken?: string;
  ipa?: string;
  asrAliases: string[];
}

export interface TtsLexicon {
  version: number;
  notes?: string;
  terms: Record<string, LexiconEntry>;
  storageUnits: Record<string, string>;
}

export interface PronunciationHintPair {
  display: string;
  spoken: string;
}

export interface AlignedSpan {
  displayStart: number;
  displayEnd: number;
  spokenStart: number;
  spokenEnd: number;
  display: string;
  spoken: string;
}

export interface NormalizedTtsText {
  displayText: string;
  spokenText: string;
  hints: PronunciationHintPair[];
  spans: AlignedSpan[];
}

export interface AsrVerificationResult {
  ok: boolean;
  entityRecall: number;
  hanziRecall: number;
  missingEntities: string[];
  problems: string[];
  /** Lower is better: 0 means clean pass. Used to pick the best candidate across retake attempts. */
  errorScore: number;
}

let cachedLexicon: TtsLexicon | null = null;

export function loadTtsLexicon(customPath?: string): TtsLexicon {
  if (!customPath && cachedLexicon) return cachedLexicon;
  const loaded = JSON.parse(readFileSync(customPath ?? LEXICON_PATH, "utf8")) as TtsLexicon;
  if (!customPath) cachedLexicon = loaded;
  return loaded;
}

const DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
const SMALL_UNITS = ["", "十", "百", "千"];
const BIG_UNITS = ["", "万", "亿", "万亿"];

function sectionToChinese(n: number): string {
  if (n === 0) return "";
  let out = "";
  let zero = false;
  let unit = 0;
  let x = n;
  while (x > 0) {
    const d = x % 10;
    if (d === 0) {
      if (out && !zero) zero = true;
    } else {
      if (zero) {
        out = DIGITS[0]! + out;
        zero = false;
      }
      out = DIGITS[d]! + SMALL_UNITS[unit]! + out;
    }
    x = Math.floor(x / 10);
    unit++;
  }
  return out;
}

/** Converts a non-negative integer or decimal string (e.g. "128", "71.8", "0.5") to natural spoken Mandarin. */
export function numberToChinese(raw: string): string {
  const clean = raw.replace(/,/g, "").trim();
  if (!/^\d+(?:\.\d+)?$/.test(clean)) return raw;
  const [intPart, decPart] = clean.split(".");
  const n = Number(intPart);
  let intZh = "";
  if (n === 0) {
    intZh = "零";
  } else if (!Number.isSafeInteger(n)) {
    intZh = Array.from(intPart!).map((c) => DIGITS[Number(c)] ?? c).join("");
  } else {
    let rem = n;
    let group = 0;
    let needZero = false;
    while (rem > 0) {
      const sec = rem % 10000;
      if (sec === 0) {
        needZero = intZh.length > 0;
      } else {
        let s = sectionToChinese(sec);
        if (needZero) {
          s += "零";
          needZero = false;
        }
        if (rem >= 10000 && sec < 1000) {
          needZero = true;
        }
        intZh = s + BIG_UNITS[group]! + intZh;
      }
      rem = Math.floor(rem / 10000);
      group++;
    }
    if (intZh.startsWith("一十")) intZh = intZh.slice(1);
  }
  if (!decPart) return intZh;
  const decZh = Array.from(decPart).map((c) => DIGITS[Number(c)] ?? c).join("");
  return `${intZh}点${decZh}`;
}

function yearToChinese(year: string): string {
  return Array.from(year).map((c) => DIGITS[Number(c)] ?? c).join("");
}

function currencyToChinese(symbol: string, numStr: string, scale?: string): string {
  const unitName = symbol === "$" ? "美元" : symbol === "¥" || symbol === "￥" ? "元" : symbol === "€" ? "欧元" : "";
  const val = Number(numStr.replace(/,/g, ""));
  if (!Number.isFinite(val)) return `${numStr}${unitName}`;
  const s = (scale ?? "").toUpperCase();
  if (s === "B") {
    const yi = val * 10;
    return `${numberToChinese(String(Number(yi.toFixed(2))))}亿${unitName}`;
  }
  if (s === "M") {
    if (val >= 100) {
      const yi = val / 100;
      return `${numberToChinese(String(Number(yi.toFixed(2))))}亿${unitName}`;
    }
    const wan = val * 100;
    return `${numberToChinese(String(Number(wan.toFixed(2))))}万${unitName}`;
  }
  if (s === "K") {
    return `${numberToChinese(String(val))}千${unitName}`;
  }
  return `${numberToChinese(numStr)}${unitName}`;
}

interface ReplacementCandidate {
  start: number;
  end: number;
  display: string;
  spoken: string;
  priority: number;
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function isAsciiWordChar(ch: string | undefined): boolean {
  return !!ch && /[A-Za-z0-9_]/.test(ch);
}

/**
 * Normalizes display text into phonetic-friendly TTS text while preserving an exact Display<->Spoken span map.
 * Existing `pronunciationHints` from the Storyboard take highest priority.
 */
export function normalizeForTts(
  displayText: string,
  existingHints: PronunciationHintPair[] = [],
  options: { mode?: "normal" | "fallback"; lexicon?: TtsLexicon } = {},
): NormalizedTtsText {
  const lex = options.lexicon ?? loadTtsLexicon();
  const mode = options.mode ?? "normal";
  const candidates: ReplacementCandidate[] = [];

  const addMatches = (regex: RegExp, priority: number, replacer: (m: RegExpExecArray) => string | null) => {
    regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(displayText)) !== null) {
      if (!m[0]) break;
      const spoken = replacer(m);
      if (spoken !== null) {
        candidates.push({ start: m.index, end: m.index + m[0].length, display: m[0], spoken, priority });
      }
    }
  };

  // Priority 100: Explicit storyboard/editor hints (exact match, ASCII-boundary-safe when alphanumeric).
  const sortedHints = [...existingHints]
    .filter((h) => h.display.trim() && h.spoken.trim())
    .sort((a, b) => b.display.length - a.display.length);
  for (const h of sortedHints) {
    const re = new RegExp(escapeRegex(h.display), "g");
    addMatches(re, 100, (m) => {
      const before = displayText[m.index - 1];
      const after = displayText[m.index + m[0].length];
      if (/^[A-Za-z0-9]/.test(h.display) && isAsciiWordChar(before)) return null;
      if (/[A-Za-z0-9]$/.test(h.display) && isAsciiWordChar(after)) return null;
      return h.spoken;
    });
  }

  // Priority 90: Storage/compute units glued to numbers: 128GB, 64 GB, 2TB, 512MB
  addMatches(/\b(\d+(?:\.\d+)?)\s*(PB|TB|GB|MB|KB)\b/gi, 90, (m) => {
    const unitKey = m[2]!.toUpperCase();
    const zhUnit = lex.storageUnits[unitKey] ?? unitKey.split("").join(" ");
    return `${numberToChinese(m[1]!)} ${zhUnit}`;
  });

  // Priority 88: Currency with optional K/M/B scale: $100M, $11M, $2.5B, ¥199
  addMatches(/([$¥￥€])\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*([KMB])?(?![A-Za-z])/gi, 88, (m) =>
    currencyToChinese(m[1]!, m[2]!, m[3]),
  );

  // Priority 86: Signed or unsigned percentages: +5.1%, -49.2%, 71.8%
  addMatches(/([+-])?(\d+(?:\.\d+)?)\s*%/g, 86, (m) => {
    const before = displayText.slice(Math.max(0, m.index - 4), m.index);
    let prefix = "";
    if (m[1] === "+") prefix = /[增涨提高升超]\s*$/.test(before) ? "" : "加";
    else if (m[1] === "-") prefix = /[降减跌少省低]\s*$/.test(before) ? "" : "负";
    return `${prefix}百分之${numberToChinese(m[2]!)}`;
  });

  // Priority 84: Multipliers: 3.5x, 5×
  addMatches(/\b(\d+(?:\.\d+)?)\s*[xX×](?![A-Za-z0-9])/g, 84, (m) => `${numberToChinese(m[1]!)}倍`);

  // Priority 82: Version numbers: V4.1, v2.3, 4.1-Flash
  addMatches(/\b([vV])(\d+(?:\.\d+)+)\b/g, 82, (m) => {
    const parts = m[2]!.split(".").map((p) => numberToChinese(p)).join("点");
    return `V ${parts}`;
  });

  // Priority 80: Years like 2026年, 2025年
  addMatches(/\b(19\d{2}|20\d{2})年/g, 80, (m) => `${yearToChinese(m[1]!)}年`);

  // Priority 75: Curated tech lexicon (longest terms first so "Character.AI" beats "AI", "OpenAI" beats "AI").
  const termEntries = Object.entries(lex.terms).sort((a, b) => b[0].length - a[0].length);
  for (const [term, entry] of termEntries) {
    const spoken = mode === "fallback" && entry.fallbackSpoken ? entry.fallbackSpoken : entry.spoken;
    const caseSensitive = /^[A-Z]{2,5}$/.test(term); // Acronyms like AI, API, GPU match uppercase cleanly
    const re = new RegExp(escapeRegex(term), caseSensitive ? "g" : "gi");
    addMatches(re, 75, (m) => {
      const before = displayText[m.index - 1];
      const after = displayText[m.index + m[0].length];
      if (/^[A-Za-z0-9]/.test(term) && isAsciiWordChar(before)) return null;
      if (/[A-Za-z0-9]$/.test(term) && isAsciiWordChar(after)) return null;
      return spoken;
    });
  }

  // Priority 60: Standalone resolutions like 4K / 8K
  addMatches(/\b([48])K\b/g, 60, (m) => `${numberToChinese(m[1]!)} K`);

  // Resolve overlaps greedily by priority desc, length desc, start asc.
  candidates.sort((a, b) => b.priority - a.priority || (b.end - b.start) - (a.end - a.start) || a.start - b.start);
  const chosen: ReplacementCandidate[] = [];
  for (const c of candidates) {
    if (chosen.some((k) => Math.max(k.start, c.start) < Math.min(k.end, c.end))) continue;
    chosen.push(c);
  }
  chosen.sort((a, b) => a.start - b.start);

  // Build spokenText and aligned spans, inserting thin spaces between CJK and ASCII boundaries for clean TTS prosody.
  let spokenOut = "";
  let cursor = 0;
  const spans: AlignedSpan[] = [];
  const hintsMap = new Map<string, string>();

  const appendRaw = (chunk: string, dStart: number, dEnd: number) => {
    if (!chunk) return;
    const sStart = spokenOut.length;
    spokenOut += chunk;
    spans.push({ displayStart: dStart, displayEnd: dEnd, spokenStart: sStart, spokenEnd: spokenOut.length, display: displayText.slice(dStart, dEnd), spoken: chunk });
  };

  for (const c of chosen) {
    if (c.start > cursor) {
      appendRaw(displayText.slice(cursor, c.start), cursor, c.start);
    }
    const prevCh = spokenOut.at(-1);
    const needLeadSpace = !!prevCh && /[\p{Script=Han}]/u.test(prevCh) && /^[A-Za-z0-9]/.test(c.spoken);
    if (needLeadSpace) spokenOut += " ";
    const sStart = spokenOut.length;
    spokenOut += c.spoken;
    const sEnd = spokenOut.length;
    const nextCh = displayText[c.end];
    const needTrailSpace = !!nextCh && /[\p{Script=Han}]/u.test(nextCh) && /[A-Za-z0-9]$/.test(c.spoken);
    if (needTrailSpace) spokenOut += " ";

    spans.push({ displayStart: c.start, displayEnd: c.end, spokenStart: sStart, spokenEnd: sEnd, display: c.display, spoken: c.spoken });
    if (c.display !== c.spoken) hintsMap.set(c.display, c.spoken);
    cursor = c.end;
  }
  if (cursor < displayText.length) {
    appendRaw(displayText.slice(cursor), cursor, displayText.length);
  }

  // Collapse double spaces without breaking span monotonicity by recomputing compact spacing only on raw gaps if needed.
  const compactSpoken = spokenOut.replace(/ {2,}/g, " ").trim();
  const hints = Array.from(hintsMap.entries()).map(([display, spoken]) => ({ display, spoken }));
  return { displayText, spokenText: compactSpoken, hints, spans };
}

/**
 * Computes character-level [start, end] timestamps on `spokenText` from aligner words, then bridges them onto
 * `displayText` characters using `normalizeForTts` spans so display tokens (e.g. "128GB", "SQLite", "71.8%")
 * lock cleanly to the audio with perceptual lead-in (`leadInSec = 0.04`).
 */
export function bridgeSpokenToDisplayTimes(
  displayText: string,
  spokenText: string,
  spokenWords: Array<[string, number, number]>,
  durationSec: number,
  hints: PronunciationHintPair[] = [],
  leadInSec = 0.04,
): { charStarts: number[]; charEnds: number[]; coverage: number } {
  const sChars = Array.from(spokenText.toLowerCase());
  const sStart: Array<number | null> = sChars.map(() => null);
  const sEnd: Array<number | null> = sChars.map(() => null);
  let cursor = 0;
  let found = 0;

  for (const [word, start, end] of spokenWords) {
    const w = Array.from(word.toLowerCase());
    if (!w.length) continue;
    const safeEnd = Math.max(start, end);
    for (let i = cursor; i + w.length <= sChars.length && i <= cursor + 16; i++) {
      if (!w.every((c, j) => sChars[i + j] === c)) continue;
      for (let j = 0; j < w.length; j++) {
        sStart[i + j] = start + ((safeEnd - start) * j) / w.length;
        sEnd[i + j] = start + ((safeEnd - start) * (j + 1)) / w.length;
      }
      cursor = i + w.length;
      found++;
      break;
    }
  }

  const known = sStart.flatMap((t, i) => (t === null ? [] : [i]));
  const fillTime = (arr: Array<number | null>, isEnd: boolean) =>
    arr.map((t, i) => {
      if (t !== null) return t;
      const before = known.findLast((k) => k < i);
      const after = known.find((k) => k > i);
      const [t0, i0] = before === undefined ? [0, -1] : [isEnd ? sEnd[before]! : sStart[before]!, before];
      const [t1, i1] = after === undefined ? [durationSec, sChars.length] : [isEnd ? sEnd[after]! : sStart[after]!, after];
      return t0 + ((t1 - t0) * (i - i0)) / (i1 - i0);
    });

  const spokenStarts = fillTime(sStart, false);
  const spokenEnds = fillTime(sEnd, true);
  const coverage = spokenWords.length ? found / spokenWords.length : 0;

  // Map UTF-16 offsets to code-point offsets cleanly.
  const dCodePoints = Array.from(displayText);
  if (displayText === spokenText) {
    return {
      charStarts: spokenStarts.map((t) => Math.max(0, t - leadInSec)),
      charEnds: spokenEnds.map((t) => Math.max(0, t - leadInSec)),
      coverage,
    };
  }

  // Reconstruct bridge using explicit hints + monotonic token alignment onto spokenText.
  const norm = normalizeForTts(displayText, hints);
  const dStarts = new Array<number>(dCodePoints.length).fill(0);
  const dEnds = new Array<number>(dCodePoints.length).fill(durationSec);

  // Locate each span's spoken substring monotonically inside actual spokenText.
  const sLower = spokenText.toLowerCase();
  const sCodeIdxFromUtf16 = (utf16: number) => Array.from(spokenText.slice(0, utf16)).length;
  const dCodeIdxFromUtf16 = (utf16: number) => Array.from(displayText.slice(0, utf16)).length;
  let searchPos = 0;

  for (const sp of norm.spans) {
    const dFrom = dCodeIdxFromUtf16(sp.displayStart);
    const dTo = dCodeIdxFromUtf16(sp.displayEnd);
    const dLen = Math.max(1, dTo - dFrom);
    const needle = sp.spoken.trim().toLowerCase();
    let idx = needle ? sLower.indexOf(needle, searchPos) : searchPos;
    if (idx < 0) idx = Math.min(searchPos, Math.max(0, spokenText.length - 1));
    const sFrom = Math.min(spokenStarts.length - 1, sCodeIdxFromUtf16(idx));
    const sTo = Math.min(spokenEnds.length, Math.max(sFrom + 1, sCodeIdxFromUtf16(idx + Math.max(1, needle.length))));
    searchPos = idx + needle.length;

    const spanT0 = spokenStarts[sFrom] ?? 0;
    const spanT1 = spokenEnds[sTo - 1] ?? durationSec;
    const isAtomicReplacement = sp.display !== sp.spoken && sp.display.length <= 16;

    for (let k = 0; k < dLen && dFrom + k < dCodePoints.length; k++) {
      if (isAtomicReplacement) {
        // Atomic entities ("128GB", "SQLite", "71.8%") highlight together across their full spoken span!
        dStarts[dFrom + k] = Math.max(0, spanT0 - leadInSec);
        dEnds[dFrom + k] = Math.max(dStarts[dFrom + k]!, spanT1 - leadInSec);
      } else {
        const frac0 = k / dLen;
        const frac1 = (k + 1) / dLen;
        const t0 = spanT0 + (spanT1 - spanT0) * frac0;
        const t1 = spanT0 + (spanT1 - spanT0) * frac1;
        dStarts[dFrom + k] = Math.max(0, t0 - leadInSec);
        dEnds[dFrom + k] = Math.max(dStarts[dFrom + k]!, t1 - leadInSec);
      }
    }
  }

  return { charStarts: dStarts, charEnds: dEnds, coverage };
}

const flatAscii = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Verifies ASR output against displayText + spokenText using canonical phonetic equivalents (fixing false
 * retries on "OpenAI"/"Open A I", "128GB"/"一百二十八G", "SQLite"/"sequel lite") while catching genuine garbles.
 */
export function verifyAsrTranscript(
  displayText: string,
  spokenText: string,
  heard: string,
  hints: PronunciationHintPair[] = [],
  lexicon?: TtsLexicon,
): AsrVerificationResult {
  const lex = lexicon ?? loadTtsLexicon();
  const heardFlat = flatAscii(heard);
  const heardNorm = heard.toLowerCase().replace(/\s+/g, "");

  // Build lookup of acceptable ASR realizations per canonical display entity.
  const aliasMap = new Map<string, string[]>();
  for (const [term, entry] of Object.entries(lex.terms)) {
    const key = flatAscii(term);
    const alts = [key, flatAscii(entry.spoken), ...(entry.fallbackSpoken ? [flatAscii(entry.fallbackSpoken)] : []), ...entry.asrAliases.map((a) => a.toLowerCase().replace(/\s+/g, ""))];
    aliasMap.set(key, Array.from(new Set(alts.filter(Boolean))));
  }
  for (const h of hints) {
    const key = flatAscii(h.display);
    if (!key) continue;
    const prev = aliasMap.get(key) ?? [key];
    prev.push(flatAscii(h.spoken), h.spoken.toLowerCase().replace(/\s+/g, ""));
    aliasMap.set(key, Array.from(new Set(prev.filter(Boolean))));
  }

  // Extract Latin/alphanumeric tech entities from displayText (e.g. OpenAI, SQLite, 128GB, YouTube, e-acc.ai).
  const entities = displayText.match(/[A-Za-z][A-Za-z0-9./+'-]*[A-Za-z0-9]|[0-9]+(?:\.[0-9]+)?(?:PB|TB|GB|MB|KB)\b/gi) ?? [];
  const missingEntities: string[] = [];

  for (const ent of entities) {
    const k = flatAscii(ent);
    if (!k || k.length <= 1) continue;
    // Storage unit tokens like 128GB can be heard as "128g", "128gb", "一百二十八g", "一百二十八gb"
    const storageMatch = ent.match(/^(\d+(?:\.\d+)?)(PB|TB|GB|MB|KB)$/i);
    const candidates = new Set<string>(aliasMap.get(k) ?? [k]);
    if (storageMatch) {
      const num = storageMatch[1]!;
      const unit = storageMatch[2]!.toUpperCase();
      const zhNum = numberToChinese(num);
      const zhUnit = (lex.storageUnits[unit] ?? unit).toLowerCase();
      candidates.add(`${num}${unit.toLowerCase()}`);
      candidates.add(`${num}${zhUnit}`);
      candidates.add(`${zhNum}${zhUnit}`);
      candidates.add(`${zhNum}${unit.toLowerCase()}`);
    }
    const matched = Array.from(candidates).some((c) => {
      if (!c) return false;
      if (/^[a-z0-9]+$/.test(c)) return heardFlat.includes(c);
      return heardNorm.includes(c);
    });
    if (!matched) missingEntities.push(ent);
  }

  const entityRecall = entities.length ? (entities.length - missingEntities.length) / entities.length : 1;

  // Hanzi LCS recall against spokenText's Hanzi (excluding expanded digits that ASR may write as Arabic digits).
  const stripDigitsZh = (s: string) => s.replace(/[零一二三四五六七八九十百千万亿点正负百分之]/g, "");
  const han = (s: string) => Array.from(stripDigitsZh(s).replace(/[^\p{Script=Han}]/gu, ""));
  const a = han(displayText);
  const b = han(heard);
  const dp = new Array<number>(b.length + 1).fill(0);
  for (const ca of a) {
    let diag = 0;
    for (let j = 1; j <= b.length; j++) {
      const above = dp[j]!;
      dp[j] = ca === b[j - 1] ? diag + 1 : Math.max(dp[j]!, dp[j - 1]!);
      diag = above;
    }
  }
  const hanziRecall = a.length ? dp[b.length]! / a.length : 1;

  const problems: string[] = [];
  for (const m of missingEntities) problems.push(`没听出「${m}」`);
  if (hanziRecall < 0.92) problems.push(`汉字只对上 ${Math.round(hanziRecall * 100)}%`);

  const errorScore = missingEntities.length * 10 + Math.max(0, 0.92 - hanziRecall) * 100;
  return { ok: problems.length === 0, entityRecall, hanziRecall, missingEntities, problems, errorScore };
}

/** Applies fallback phonetic expansion ONLY to tokens that ASR missed on Attempt 0. */
export function expandFallbackTokens(spokenText: string, missingEntities: string[], lexicon?: TtsLexicon): string {
  const lex = lexicon ?? loadTtsLexicon();
  let out = spokenText;
  for (const ent of missingEntities) {
    const entry = Object.entries(lex.terms).find(([k]) => k.toLowerCase() === ent.toLowerCase())?.[1];
    const replacement = entry?.fallbackSpoken ?? (/^[A-Z]{2,6}$/.test(ent) ? ent.split("").join(" ") : ent.replace(/([a-z])([A-Z])/g, "$1 $2"));
    if (replacement && replacement !== ent) {
      out = out.replace(new RegExp(escapeRegex(ent), "gi"), replacement);
    }
  }
  return out.replace(/ {2,}/g, " ").trim();
}

/** Builds a W3C PLS XML pronunciation dictionary from industry/tts-lexicon.json for ElevenLabs API upload. */
export function buildElevenLabsPlsXml(lexicon?: TtsLexicon): string {
  const lex = lexicon ?? loadTtsLexicon();
  const escXml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const lexemes = Object.entries(lex.terms).map(([term, entry]) => {
    const body = entry.ipa
      ? `    <phoneme>${escXml(entry.ipa)}</phoneme>`
      : `    <alias>${escXml(entry.spoken)}</alias>`;
    return `  <lexeme>\n    <grapheme>${escXml(term)}</grapheme>\n${body}\n  </lexeme>`;
  });
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<lexicon version="1.0" xmlns="http://www.w3.org/2005/01/pronunciation-lexicon" alphabet="ipa" xml:lang="zh-CN">`,
    ...lexemes,
    `</lexicon>`,
  ].join("\n");
}
