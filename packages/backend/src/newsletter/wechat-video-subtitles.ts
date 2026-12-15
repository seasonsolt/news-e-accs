// SOTA Chinese + bilingual tech word segmentation, balanced subtitle chunking, headline word-safe wrapping,
// spoken-to-display forced-alignment timestamp bridging, and instant preview timing estimation for
// WeChat Channels (视频号) 「AI 早报」.
//
// Zero external dependencies: uses Node 24's built-in Intl.Segmenter("zh-CN", { granularity: "word" })
// layered with an indivisible ASCII/tech/numeric pre-tokenizer, a longest-match AI compound shield,
// and CJK kinsoku (避头尾) rules so words like "音乐", "种子", "工具", "智能体", "成功率", "71.8%",
// and "DeepSeek-V4.1" NEVER split mid-word across subtitles or display headlines.
import {
  WECHAT_VIDEO_LIMITS,
  type BeatTiming,
  type PronunciationHint,
  type StoryboardBeat,
  type SubtitleClip,
  type SubtitleToken,
  type TimedWord,
  type VideoCutTiming,
} from "@aihot/contracts/wechat-video";

/** Maximum visual width of one subtitle line inside the full-width 976px centered 9:16 stage at 52px Noto Sans SC. */
export const SUBTITLE_MAX_EM = 15.5;
/** Maximum visual width of one subtitle line inside the 1920×1080 16:9 landscape lower-third at 44px Noto Sans SC. */
export const SUBTITLE_MAX_EM_16X9 = 24;
/** Minimum preferred visual width for a trailing split chunk, preventing ugly 1–2 char orphan lines. */
const SUBTITLE_MIN_TAIL_EM = 2.4;
/** Perceptual look-ahead lead-in (seconds) so word highlight pops feel dead-on sync with audio onset. */
export const SUBTITLE_LEAD_IN_SEC = 0.04;

export interface BroadcastToken {
  text: string;
  /** Inclusive Unicode code-point start offset in the source string. */
  from: number;
  /** Exclusive Unicode code-point end offset in the source string. */
  to: number;
  isSpace: boolean;
  width: number;
}

export interface SubtitleLine {
  text: string;
  /** Code-point offset where this line begins in the beat's display narration. */
  from: number;
  /** Code-point offset where this line ends (exclusive) in the beat's display narration. */
  to: number;
  tokens: BroadcastToken[];
}

export type AlignedWordInput = readonly [word: string, startSec: number, endSec: number] | TimedWord;

const zhSegmenter = new Intl.Segmenter("zh-CN", { granularity: "word" });

/**
 * Indivisible ASCII/numeric/tech/currency patterns locked BEFORE CJK segmentation.
 * Prevents Intl.Segmenter from detaching `%` from `71.8%`, hyphens from `DeepSeek-V4.1-Flash-1017`,
 * or dots from `Character.AI` / `e-acc.ai`.
 */
const ZH_QTY_UNITS = "万亿美元|亿美元|亿元|万美元|万元|千万|百万|万人|亿人|美元|元|倍|年|月|日|万|亿";

const ATOMIC_TOKEN_RE = new RegExp(
  [
    // Currency + number + optional space + Chinese/SI scale unit (e.g. $100M, ¥199, $1.5 亿)
    String.raw`[$¥€£]\d[\d,]*(?:\.\d+)?(?:[ \t]*(?:[KMBTkmb]|${ZH_QTY_UNITS}))?`,
    // Compound ASCII/tech identifiers, versions, domains, model IDs (e.g. DeepSeek-V4.1-Flash-1017, Character.AI, e-acc.ai)
    String.raw`[A-Za-z][A-Za-z0-9]*(?:[._/:+-][A-Za-z0-9]+)+`,
    // Numbers / decimals / ratios with attached or single-space-glued units (e.g. 71.8%, 128GB, 1 亿美元, 1100 万, 24 年)
    String.raw`\d[\d,]*(?:\.\d+)?(?:[:/-]\d+(?:\.\d+)?)*(?:[%‰°℃+]|[ \t]?(?:GB|TB|MB|KB|ms|fps|kHz|Hz|nm|G|K|M|B|T)(?![A-Za-z])|[ \t]?(?:${ZH_QTY_UNITS}))?`,
    // Plain Latin words (including contractions / possessives)
    String.raw`[A-Za-z][A-Za-z0-9'’]*`,
    // Whitespace runs
    String.raw`\s+`,
  ].join("|"),
  "gu",
);

/**
 * High-frequency modern AI/tech/media Chinese compounds locked BEFORE ICU segmentation so ICU cannot
 * mis-cut compounds (e.g. "将成功率" -> "将成|功率" or "关停了" -> "关|停了" or "椭圆曲线").
 */
const AI_TECH_COMPOUNDS = [
  "应用构建器", "万亿美元", "变现资格", "变现模式", "开源模型", "开源框架", "闭源模型", "开源社区",
  "基准测试", "聊天机器人", "自动驾驶", "具身智能", "世界模型", "强化学习", "深度伪造", "安全边界",
  "椭圆曲线", "智能眼镜", "系统工程", "数据分析", "智能助手",
  "亿美元", "人民币", "智能体", "大模型", "多模态", "预训练", "后训练", "时间戳", "成功率",
  "准确率", "召回率", "吞吐量", "工作流", "代码库", "提示词", "上下文", "检测器", "构建器",
  "音视频", "视频号", "公众号", "一刀切", "亚研院", "写代码", "写文案", "做视频", "创作者",
  "版权方", "开发者", "发布会", "新功能", "注意力", "参数量", "性价比", "订阅制", "免费版",
  "付费版", "商业化", "反垄断",
  "变现", "开源", "闭源", "显存", "微调", "算力", "推理", "训练", "延迟", "幻觉", "蒸馏",
  "量化", "实测", "跑通", "关停", "封杀", "分成", "芯片", "框架", "模型", "插件", "早报",
  "快讯", "头条", "彩蛋", "估值", "融资", "首发", "灰度", "全量", "极简", "编程", "饭碗",
  "合规", "隐私", "版权", "水印", "溯源", "越狱", "对齐", "音乐", "种子", "工具", "资格", "额度", "众筹", "闲置", "离线", "端侧", "云端", "词级", "单价",
].sort((a, b) => b.length - a.length);

const AI_COMPOUND_RE = new RegExp(AI_TECH_COMPOUNDS.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gu");

/** Natural pause particles where breaking right AFTER reads smoothly. */
const PREFERRED_BREAK_AFTER = new Set([
  "的", "了", "把", "在", "被", "将", "对", "让", "从", "给", "和", "与", "或", "但", "却", "并", "而", "就", "都", "正", "会", "能", "也", "还", "里", "上", "中", "后",
]);
/** Particles that read awkwardly at the very START of a wrapped subtitle line. */
const AVOID_LINE_START = new Set(["的", "了", "着", "过", "地", "得", "们", "吗", "呢", "吧", "啊", "呀"]);

const CLOSING_KINSOKU_RE = /^[，。！？；：、）》」』】…—.,!?;:)\]}%‰]+$/u;
const OPENING_KINSOKU_RE = /^[（《「『【(\[{]+$/u;
const CJK_FULLWIDTH_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF]/u;

/** Estimates rendered visual width in CJK em units (1.0 = one square Chinese glyph). */
export function visualWidth(text: string): number {
  let w = 0;
  for (const ch of text) {
    if (/\s/.test(ch)) w += 0.32;
    else if (CJK_FULLWIDTH_RE.test(ch)) w += 1.0;
    else if (/[A-Z]/.test(ch)) w += 0.62;
    else if (/[a-z0-9]/.test(ch)) w += 0.54;
    else w += 0.45;
  }
  return w;
}

/** Escapes HTML special characters safely. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);
}

/**
 * Segments a CJK/punctuation slice: locks longest-match AI/tech compounds BEFORE calling
 * Intl.Segmenter("zh-CN", { granularity: "word" }) so ICU cannot mis-split tech vocabulary.
 */
function segmentCjkSlice(slice: string): string[] {
  const out: string[] = [];
  let cursor = 0;
  AI_COMPOUND_RE.lastIndex = 0;
  for (const match of slice.matchAll(AI_COMPOUND_RE)) {
    const idx = match.index!;
    if (idx > cursor) {
      for (const seg of zhSegmenter.segment(slice.slice(cursor, idx))) {
        out.push(seg.segment);
      }
    }
    out.push(match[0]);
    cursor = idx + match[0].length;
  }
  if (cursor < slice.length) {
    for (const seg of zhSegmenter.segment(slice.slice(cursor))) {
      out.push(seg.segment);
    }
  }
  return out;
}

/**
 * 3-stage AI-aware word segmentation:
 * 1) Lock compound ASCII/tech/numeric/currency tokens;
 * 2) Lock AI/tech compounds + segment remaining CJK via Intl.Segmenter("zh-CN", { granularity: "word" });
 * 3) Attach opening/closing kinsoku punctuation so punctuation never strands at line edges.
 */
export function segmentBroadcastTokens(text: string): BroadcastToken[] {
  if (!text) return [];
  const rawPieces: string[] = [];
  let lastIndex = 0;
  ATOMIC_TOKEN_RE.lastIndex = 0;
  for (const match of text.matchAll(ATOMIC_TOKEN_RE)) {
    const idx = match.index!;
    if (idx > lastIndex) rawPieces.push(...segmentCjkSlice(text.slice(lastIndex, idx)));
    rawPieces.push(match[0]);
    lastIndex = idx + match[0].length;
  }
  if (lastIndex < text.length) rawPieces.push(...segmentCjkSlice(text.slice(lastIndex)));

  // Stage 3: Kinsoku (避头尾) binding.
  const bound: string[] = [];
  for (let i = 0; i < rawPieces.length; i++) {
    const piece = rawPieces[i]!;
    if (CLOSING_KINSOKU_RE.test(piece) && bound.length > 0 && !/^\s+$/.test(bound.at(-1)!)) {
      bound[bound.length - 1] += piece;
    } else if (OPENING_KINSOKU_RE.test(piece) && i + 1 < rawPieces.length && !/^\s+$/.test(rawPieces[i + 1]!)) {
      rawPieces[i + 1] = piece + rawPieces[i + 1]!;
    } else {
      bound.push(piece);
    }
  }

  const out: BroadcastToken[] = [];
  let cpCursor = 0;
  for (const piece of bound) {
    const cpLen = Array.from(piece).length;
    out.push({
      text: piece,
      from: cpCursor,
      to: cpCursor + cpLen,
      isSpace: /^\s+$/.test(piece),
      width: visualWidth(piece),
    });
    cpCursor += cpLen;
  }
  return out;
}

/** Convenience wrapper returning segmented string pieces. */
export function tokens(text: string): string[] {
  return segmentBroadcastTokens(text).map((t) => t.text);
}

/** Finds all code-point ranges in `text` matched by any keyword (case-insensitive, longest first). */
function keywordRanges(text: string, keywords: readonly string[] | undefined): Array<[number, number]> {
  if (!keywords?.length) return [];
  const lower = text.toLowerCase();
  const sorted = [...new Set(keywords.map((k) => k.trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
  const ranges: Array<[number, number]> = [];
  const utf16ToCp = new Map<number, number>();
  let cp = 0;
  for (let u = 0; u < text.length; ) {
    utf16ToCp.set(u, cp);
    const code = text.codePointAt(u)!;
    u += code > 0xffff ? 2 : 1;
    cp++;
  }
  utf16ToCp.set(text.length, cp);

  for (const kw of sorted) {
    const needle = kw.toLowerCase();
    let pos = 0;
    while ((pos = lower.indexOf(needle, pos)) !== -1) {
      const from = utf16ToCp.get(pos) ?? 0;
      const to = utf16ToCp.get(pos + needle.length) ?? cp;
      if (to > from) ranges.push([from, to]);
      pos += needle.length;
    }
  }
  return ranges;
}

function overlapsAny(from: number, to: number, ranges: ReadonlyArray<[number, number]>): boolean {
  return ranges.some(([a, b]) => from < b && to > a);
}

/**
 * Renders any headline or callout copy as word-safe inline-block tokens so Chrome NEVER splits
 * Chinese words ("音乐", "种子", "智能体") or tech tokens ("DeepSeek-V4.1", "71.8%") mid-word.
 */
export function renderWordSafeHtml(
  text: string,
  opts: { highlightWords?: readonly string[]; tokenClass?: string; highlightClass?: string } = {},
): string {
  const tokenClass = opts.tokenClass ?? "tk";
  const highlightClass = opts.highlightClass ?? "hl";
  const segs = segmentBroadcastTokens(text);
  const hlRanges = keywordRanges(text, opts.highlightWords);
  return segs
    .map((t) => {
      if (t.isSpace) return " ";
      const isHl = overlapsAny(t.from, t.to, hlRanges);
      const cls = isHl ? `${tokenClass} ${highlightClass}` : tokenClass;
      return `<span class="${cls}">${escapeHtml(t.text)}</span>`;
    })
    .join("");
}

/** Splits a single oversized phrase into balanced word-safe lines via dynamic programming. */
function balancedSplitTokens(phraseTokens: BroadcastToken[], maxEm: number): BroadcastToken[][] {
  let start = 0;
  let end = phraseTokens.length;
  while (start < end && phraseTokens[start]!.isSpace) start++;
  while (end > start && phraseTokens[end - 1]!.isSpace) end--;
  const slice = phraseTokens.slice(start, end);
  if (!slice.length) return [];

  const totalWidth = slice.reduce((sum, t) => sum + t.width, 0);
  if (totalWidth <= maxEm) return [slice];

  const n = slice.length;
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i]! + slice[i]!.width;

  const lineWidth = (i: number, j: number): number => {
    let a = i;
    let b = j;
    while (a < b && slice[a]!.isSpace) a++;
    while (b > a && slice[b - 1]!.isSpace) b--;
    return b <= a ? 0 : prefix[b]! - prefix[a]!;
  };

  const firstNonSpace = (i: number, j: number): BroadcastToken | undefined => {
    for (let k = i; k < j; k++) if (!slice[k]!.isSpace) return slice[k];
    return undefined;
  };

  const targetLines = Math.max(2, Math.ceil(totalWidth / maxEm));
  const ideal = totalWidth / targetLines;

  const dp = new Float64Array(n + 1).fill(Infinity);
  const prev = new Int32Array(n + 1).fill(-1);
  dp[0] = 0;

  for (let j = 1; j <= n; j++) {
    if (slice[j - 1]!.isSpace && j < n) continue;
    for (let i = j - 1; i >= 0; i--) {
      if (i > 0 && slice[i - 1]!.isSpace && slice[i]!.isSpace) continue;
      if (dp[i] === Infinity) continue;
      const w = lineWidth(i, j);
      if (w === 0) continue;
      const singleTokenOverflow = j - i === 1 && w > maxEm;
      if (w > maxEm && !singleTokenOverflow) break;

      const diff = w - ideal;
      let cost = diff * diff;
      if (w < SUBTITLE_MIN_TAIL_EM) cost += (j === n ? 80 : 35) * (SUBTITLE_MIN_TAIL_EM - w + 1);
      // Avoid starting a wrapped line with a dangling structural particle like "的/了/着".
      if (i > 0) {
        const leadTok = firstNonSpace(i, j);
        if (leadTok && AVOID_LINE_START.has(leadTok.text)) cost += 7.5;
      }
      // Reward natural pause boundaries right after particles or spaces.
      if (j < n) {
        const lastWord = slice[j - 1]!.text;
        if (PREFERRED_BREAK_AFTER.has(lastWord)) cost -= 2.2;
        else if (slice[j]!.isSpace) cost -= 0.9;
      }
      cost += 2.5;

      const cand = dp[i]! + cost;
      if (cand < dp[j]!) {
        dp[j] = cand;
        prev[j] = i;
      }
    }
  }

  if (prev[n] === -1) {
    const out: BroadcastToken[][] = [];
    let cur: BroadcastToken[] = [];
    let cw = 0;
    for (const tok of slice) {
      if (cur.length && cw + tok.width > maxEm) {
        out.push(cur);
        cur = tok.isSpace ? [] : [tok];
        cw = tok.isSpace ? 0 : tok.width;
      } else {
        cur.push(tok);
        cw += tok.width;
      }
    }
    if (cur.length) out.push(cur);
    return out;
  }

  const lines: BroadcastToken[][] = [];
  let cursor = n;
  while (cursor > 0) {
    const p = prev[cursor]!;
    let a = p;
    let b = cursor;
    while (a < b && slice[a]!.isSpace) a++;
    while (b > a && slice[b - 1]!.isSpace) b--;
    if (b > a) lines.push(slice.slice(a, b));
    cursor = p;
  }
  return lines.reverse();
}

const TRAILING_STRIP_PUNCT_RE = /[，。；：,.;:、]+$/u;
const SENTENCE_END_RE = /[。！？.!?]\s*$/u;

/**
 * Cuts a spoken display sentence into balanced, single-line, word-safe subtitles (never splitting inside
 * any segmented Chinese word, English identifier, or number+unit).
 */
export function chunkSubtitles(text: string, maxEm: number = SUBTITLE_MAX_EM): SubtitleLine[] {
  if (!text.trim()) return [];
  const rawPhrases = text.split(/(?<=[，。！？；：])|(?<=[,.!?;:])(?![A-Za-z0-9])/u).filter((p) => p.length > 0);
  const grouped: Array<{ raw: string; from: number }> = [];
  let cpOffset = 0;
  for (const phrase of rawPhrases) {
    const cpLen = Array.from(phrase).length;
    const prev = grouped.at(-1);
    if (
      prev &&
      !SENTENCE_END_RE.test(prev.raw) &&
      visualWidth((prev.raw + phrase).trim().replace(TRAILING_STRIP_PUNCT_RE, "")) <= maxEm
    ) {
      prev.raw += phrase;
    } else {
      grouped.push({ raw: phrase, from: cpOffset });
    }
    cpOffset += cpLen;
  }

  const result: SubtitleLine[] = [];
  for (const g of grouped) {
    const trimmedStart = g.raw.trimStart();
    const leadTrimCp = Array.from(g.raw).length - Array.from(trimmedStart).length;
    const cleaned = trimmedStart.trimEnd().replace(TRAILING_STRIP_PUNCT_RE, "").trimEnd();
    if (!cleaned) continue;
    const baseFrom = g.from + leadTrimCp;
    const phraseTokens = segmentBroadcastTokens(cleaned).map((t) => ({
      ...t,
      from: baseFrom + t.from,
      to: baseFrom + t.to,
    }));
    const splitLines = balancedSplitTokens(phraseTokens, maxEm);
    for (const lineTokens of splitLines) {
      const cleanTokens = lineTokens.map((t, idx) => {
        if (idx !== lineTokens.length - 1) return t;
        const stripped = t.text.replace(TRAILING_STRIP_PUNCT_RE, "");
        if (stripped === t.text) return t;
        const removed = Array.from(t.text).length - Array.from(stripped).length;
        return { ...t, text: stripped, to: t.to - removed, width: visualWidth(stripped) };
      }).filter((t) => t.text.length > 0);
      if (!cleanTokens.length) continue;
      const lineText = cleanTokens.map((t) => t.text).join("").trim();
      if (!lineText) continue;
      result.push({
        text: lineText,
        from: cleanTokens[0]!.from,
        to: cleanTokens.at(-1)!.to,
        tokens: cleanTokens,
      });
    }
  }
  return result;
}

function normalizeWordInput(w: AlignedWordInput): readonly [string, number, number] {
  return "text" in w ? [w.text, w.start, w.end] : w;
}

/**
 * Aligns forced-aligner words (`[word, startSec, endSec]` or `TimedWord`) onto each code point of `text`,
 * interpolating skipped punctuation/spaces smoothly between known anchors.
 */
export function alignWordsToChars(
  text: string,
  words: ReadonlyArray<AlignedWordInput>,
  durationSec: number,
): { startAt: number[]; endAt: number[]; foundRatio: number } {
  const chars = Array.from(text.toLowerCase());
  const n = chars.length;
  if (n === 0) return { startAt: [], endAt: [], foundRatio: 1 };

  const startAt: Array<number | null> = new Array(n).fill(null);
  const endAt: Array<number | null> = new Array(n).fill(null);
  let cursor = 0;
  let found = 0;

  for (const item of words) {
    const [word, s, e] = normalizeWordInput(item);
    const w = Array.from(word.toLowerCase().trim()).filter((c) => !/\s/.test(c));
    if (!w.length) continue;
    const clampedEnd = Math.max(s, Math.min(e, durationSec));
    const clampedStart = Math.max(0, Math.min(s, clampedEnd));
    const maxLookahead = Math.min(n, cursor + 18);
    for (let i = cursor; i < maxLookahead; i++) {
      const indices: number[] = [];
      let p = i;
      let ok = true;
      for (const ch of w) {
        while (p < n && p < i + w.length + 6 && /[\s.,'’\-·/]/.test(chars[p]!)) p++;
        if (p >= n || chars[p] !== ch) {
          ok = false;
          break;
        }
        indices.push(p);
        p++;
      }
      if (!ok) continue;
      const span = clampedEnd - clampedStart;
      indices.forEach((charIdx, j) => {
        startAt[charIdx] = clampedStart + (span * j) / indices.length;
        endAt[charIdx] = clampedStart + (span * (j + 1)) / indices.length;
      });
      cursor = indices.at(-1)! + 1;
      found++;
      break;
    }
  }

  const known = startAt.flatMap((t, i) => (t === null ? [] : [i]));
  const filledStart = startAt.map((t, i) => {
    if (t !== null) return t;
    const before = known.findLast((k) => k < i);
    const after = known.find((k) => k > i);
    const [t0, i0] = before === undefined ? [0, -1] : [endAt[before]!, before];
    const [t1, i1] = after === undefined ? [durationSec, n] : [startAt[after]!, after];
    return t0 + ((t1 - t0) * (i - i0)) / (i1 - i0);
  });
  const filledEnd = endAt.map((t, i) => {
    if (t !== null) return t;
    const nextStart = i + 1 < n ? filledStart[i + 1]! : durationSec;
    return Math.max(filledStart[i]!, nextStart);
  });

  return {
    startAt: filledStart,
    endAt: filledEnd,
    foundRatio: words.length ? found / words.length : 0,
  };
}

/**
 * Projects character timestamps from `spokenText` (used by TTS + ForcedAligner) onto `displayText`
 * (shown on screen with crisp numerals/brands like "128GB", "71.8%", "SQLite", "e-acc.ai").
 */
export function bridgeSpokenToDisplayTimes(
  displayText: string,
  spokenText: string | undefined,
  words: ReadonlyArray<AlignedWordInput>,
  durationSec: number,
  pronunciationHints: ReadonlyArray<PronunciationHint> = [],
): { startAt: number[]; endAt: number[]; foundRatio: number } {
  const spoken = spokenText?.trim() || displayText;
  const aligned = alignWordsToChars(spoken, words, durationSec);
  if (spoken === displayText) return aligned;

  const dChars = Array.from(displayText);
  const sChars = Array.from(spoken);
  const dn = dChars.length;
  const sn = sChars.length;
  if (dn === 0) return { startAt: [], endAt: [], foundRatio: aligned.foundRatio };
  if (sn === 0) return alignWordsToChars(displayText, [], durationSec);

  type Anchor = { df: number; dt: number; sf: number; st: number };
  const anchors: Anchor[] = [];
  const toCpPos = (str: string, utf16Index: number) => Array.from(str.slice(0, utf16Index)).length;
  const dLower = displayText.toLowerCase();
  const sLower = spoken.toLowerCase();

  let dSearchFrom = 0;
  let sSearchFrom = 0;
  const orderedHints: Array<{ dPos: number; dLen: number; hint: PronunciationHint }> = [];
  for (const hint of pronunciationHints) {
    if (!hint.display || !hint.spoken) continue;
    let at = 0;
    const needle = hint.display.toLowerCase();
    while ((at = dLower.indexOf(needle, at)) !== -1) {
      orderedHints.push({ dPos: at, dLen: needle.length, hint });
      at += needle.length;
    }
  }
  orderedHints.sort((a, b) => a.dPos - b.dPos || b.dLen - a.dLen);

  for (const item of orderedHints) {
    if (item.dPos < dSearchFrom) continue;
    const sIdx = sLower.indexOf(item.hint.spoken.toLowerCase(), sSearchFrom);
    if (sIdx === -1) continue;
    const df = toCpPos(displayText, item.dPos);
    const dt = df + Array.from(item.hint.display).length;
    const sf = toCpPos(spoken, sIdx);
    const st = sf + Array.from(item.hint.spoken).length;
    anchors.push({ df, dt, sf, st });
    dSearchFrom = item.dPos + item.dLen;
    sSearchFrom = sIdx + item.hint.spoken.length;
  }

  const fullAnchors: Anchor[] = [];
  const gapBounds = [
    { d0: 0, s0: 0 },
    ...anchors.flatMap((a) => [{ d0: a.df, s0: a.sf, anchor: a }]),
    { d0: dn, s0: sn },
  ];
  let prevD = 0;
  let prevS = 0;
  for (const bound of gapBounds) {
    let di = prevD;
    let si = prevS;
    while (di < bound.d0 && si < bound.s0) {
      if (dChars[di]!.toLowerCase() === sChars[si]!.toLowerCase()) {
        fullAnchors.push({ df: di, dt: di + 1, sf: si, st: si + 1 });
        di++;
        si++;
      } else {
        let foundS = -1;
        for (let k = si + 1; k < Math.min(bound.s0, si + 10); k++) {
          if (sChars[k]!.toLowerCase() === dChars[di]!.toLowerCase()) {
            foundS = k;
            break;
          }
        }
        let foundD = -1;
        for (let k = di + 1; k < Math.min(bound.d0, di + 10); k++) {
          if (dChars[k]!.toLowerCase() === sChars[si]!.toLowerCase()) {
            foundD = k;
            break;
          }
        }
        if (foundS !== -1 && (foundD === -1 || foundS - si <= foundD - di)) si = foundS;
        else if (foundD !== -1) di = foundD;
        else {
          di++;
          si++;
        }
      }
    }
    if ("anchor" in bound && bound.anchor) {
      fullAnchors.push(bound.anchor);
      prevD = bound.anchor.dt;
      prevS = bound.anchor.st;
    } else {
      prevD = bound.d0;
      prevS = bound.s0;
    }
  }

  const startAt = new Array<number>(dn);
  const endAt = new Array<number>(dn);
  const covered = new Array<boolean>(dn).fill(false);

  for (const a of fullAnchors) {
    const t0 = aligned.startAt[Math.min(a.sf, sn - 1)] ?? 0;
    const t1 = aligned.endAt[Math.min(Math.max(a.st - 1, a.sf), sn - 1)] ?? durationSec;
    const len = Math.max(1, a.dt - a.df);
    for (let j = 0; j < len && a.df + j < dn; j++) {
      startAt[a.df + j] = t0 + ((t1 - t0) * j) / len;
      endAt[a.df + j] = t0 + ((t1 - t0) * (j + 1)) / len;
      covered[a.df + j] = true;
    }
  }

  const known = covered.flatMap((ok, idx) => (ok ? [idx] : []));
  for (let i = 0; i < dn; i++) {
    if (covered[i]) continue;
    const before = known.findLast((k) => k < i);
    const after = known.find((k) => k > i);
    const [t0, i0] = before === undefined ? [0, -1] : [endAt[before]!, before];
    const [t1, i1] = after === undefined ? [durationSec, dn] : [startAt[after]!, after];
    startAt[i] = t0 + ((t1 - t0) * (i - i0)) / (i1 - i0);
    endAt[i] = t0 + ((t1 - t0) * (i + 1 - i0)) / (i1 - i0);
  }

  return { startAt, endAt, foundRatio: aligned.foundRatio };
}

/**
 * Builds contract `SubtitleClip[]` for one beat from forced-alignment output (accepts either raw
 * `[word, start, end]` aligner tuples or contract `TimedWord[]`), applying `-40ms` perceptual lead-in
 * and marking `highlight` tokens matching `highlightKeywords`.
 */
export function buildBeatSubtitles(input: {
  beatId: string;
  displayText: string;
  spokenText?: string;
  pronunciationHints?: ReadonlyArray<PronunciationHint>;
  highlightKeywords?: ReadonlyArray<string>;
  words: ReadonlyArray<AlignedWordInput>;
  beatStartSec: number;
  spokenDurationSec: number;
  /** Optional ceiling (e.g. next beat audio start - 0.04s) so captions never bleed into the next beat. */
  maxEndSec?: number;
  maxEm?: number;
}): { clips: SubtitleClip[]; foundRatio: number } {
  const {
    beatId, displayText, spokenText, pronunciationHints, highlightKeywords,
    words, beatStartSec, spokenDurationSec, maxEndSec, maxEm = SUBTITLE_MAX_EM,
  } = input;
  const lines = chunkSubtitles(displayText, maxEm);
  if (!lines.length) return { clips: [], foundRatio: 1 };

  const bridged = bridgeSpokenToDisplayTimes(displayText, spokenText, words, spokenDurationSec, pronunciationHints);
  const hlRanges = keywordRanges(displayText, highlightKeywords);
  const ceiling = maxEndSec ?? beatStartSec + spokenDurationSec + 0.25;

  const clips: SubtitleClip[] = lines.map((line, idx) => {
    const nextLine = lines[idx + 1];
    const timedTokens: SubtitleToken[] = line.tokens.map((tok) => {
      const rawStart = beatStartSec + (bridged.startAt[tok.from] ?? 0);
      const lastCharIdx = Math.max(tok.from, tok.to - 1);
      const rawEnd = beatStartSec + (bridged.endAt[lastCharIdx] ?? spokenDurationSec);
      const at = Math.max(beatStartSec, rawStart - SUBTITLE_LEAD_IN_SEC);
      const isKeyword = !tok.isSpace && overlapsAny(tok.from, tok.to, hlRanges);
      return {
        text: tok.text,
        at,
        end: Math.max(at + 0.08, rawEnd),
        ...(isKeyword ? { highlight: true } : {}),
      };
    });

    const firstWord = timedTokens.find((t) => !/^\s+$/.test(t.text)) ?? timedTokens[0]!;
    const lastWord = timedTokens.findLast((t) => !/^\s+$/.test(t.text)) ?? timedTokens.at(-1)!;
    const clipStart = firstWord.at;
    const nextStart = nextLine
      ? Math.max(beatStartSec, beatStartSec + (bridged.startAt[nextLine.from] ?? spokenDurationSec) - SUBTITLE_LEAD_IN_SEC)
      : Math.min(ceiling, Math.max((lastWord.end ?? clipStart + 0.2) + 0.14, beatStartSec + spokenDurationSec));
    const clipEnd = Math.min(ceiling, Math.max(clipStart + 0.28, nextStart));

    return {
      beatId,
      start: clipStart,
      end: clipEnd,
      tokens: timedTokens,
    };
  });

  // Several display lines can map to a single aligned word. Share its time without stacking captions.
  const minHold = Math.min(0.28, (ceiling - beatStartSec) / clips.length);
  let previousEnd = beatStartSec;
  for (const [i, clip] of clips.entries()) {
    const latest = ceiling - (clips.length - i) * minHold;
    clip.start = Math.max(previousEnd, Math.min(clip.start, latest));
    clip.end = Math.min(latest + minHold, Math.max(clip.start + minHold, clip.end));
    for (const token of clip.tokens) {
      token.at = Math.max(clip.start, Math.min(token.at, clip.end - Math.min(0.08, minHold)));
      token.end = Math.min(clip.end, Math.max(token.at, token.end ?? clip.end));
    }
    previousEnd = clip.end;
  }
  return { clips, foundRatio: bridged.foundRatio };
}

/**
 * Deterministic preview timing estimator for a single beat (zero audio required).
 */
export function estimateBeatSubtitles(input: {
  beatId: string;
  displayText: string;
  highlightKeywords?: ReadonlyArray<string>;
  beatStartSec: number;
  durationSec: number;
  maxEm?: number;
}): SubtitleClip[] {
  const { beatId, displayText, highlightKeywords, beatStartSec, durationSec, maxEm = SUBTITLE_MAX_EM } = input;
  const segs = segmentBroadcastTokens(displayText).filter((t) => !t.isSpace);
  if (!segs.length) return [];
  const weights = segs.map((t) => Math.max(0.45, t.width + (/[，。！？；：]/.test(t.text) ? 0.65 : 0)));
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const words: TimedWord[] = [];
  let acc = 0;
  for (let i = 0; i < segs.length; i++) {
    const start = (acc / totalWeight) * durationSec;
    acc += weights[i]!;
    const end = (acc / totalWeight) * durationSec;
    words.push({ text: segs[i]!.text, start, end });
  }
  return buildBeatSubtitles({
    beatId,
    displayText,
    highlightKeywords,
    words,
    beatStartSec,
    spokenDurationSec: durationSec,
    maxEndSec: beatStartSec + durationSec,
    maxEm,
  }).clips;
}

/**
 * Merges consecutive same-beat subtitle clips whose combined visual width fits inside `maxEm`
 * (default `SUBTITLE_MAX_EM_16X9 = 24`), allowing a single 9:16 forced-aligned `VideoCutTiming`
 * to render crisp wider lower-third subtitles in 16:9 landscape without re-running alignment.
 */
export function mergeSubtitlesForLandscape(
  timing: VideoCutTiming,
  maxEm: number = SUBTITLE_MAX_EM_16X9,
): VideoCutTiming {
  const merged: SubtitleClip[] = [];
  for (const clip of timing.subtitles) {
    const prev = merged.at(-1);
    const clipText = clip.tokens.map((t) => t.text).join("");
    const prevText = prev ? prev.tokens.map((t) => t.text).join("") : "";
    const gap = prev ? clip.start - prev.end : Number.POSITIVE_INFINITY;
    const prevEndsSentence = /[。！？!?]$/.test(prevText.trim());
    if (
      prev
      && prev.beatId === clip.beatId
      && !prevEndsSentence
      && gap >= -0.05
      && gap <= 0.35
      && visualWidth(prevText) + visualWidth(clipText) + 0.35 <= maxEm
    ) {
      const needsSpace = /[A-Za-z0-9]$/.test(prevText) && /^[A-Za-z0-9]/.test(clipText);
      const joinTok: SubtitleToken[] = needsSpace ? [{ text: " ", at: clip.start, end: clip.start }] : [];
      merged[merged.length - 1] = {
        beatId: prev.beatId,
        start: prev.start,
        end: Math.max(prev.end, clip.end),
        tokens: [...prev.tokens, ...joinTok, ...clip.tokens],
      };
    } else {
      merged.push(clip);
    }
  }
  return { ...timing, subtitles: merged };
}

/**
 * Synthesizes a full `VideoCutTiming` directly from storyboard beats using speech-rate estimation
 * (~4.5 chars/sec + per-beat pauses) for instant 60fps browser preview in the Admin Storyboard Studio.
 */
export function estimateStoryboardTiming(
  // Only what timing reads, so a beat of either 视频号 format (the daily news video, 「AI 一问」) fits.
  beats: ReadonlyArray<
    Pick<StoryboardBeat, "id" | "narrationDisplay" | "narrationSpoken" | "highlightKeywords"> & {
      delivery: Pick<StoryboardBeat["delivery"], "pace" | "pauseBeforeMs" | "pauseAfterMs">;
    }
  >,
  options: { maxEm?: number } = {},
): VideoCutTiming {
  const maxEm = options.maxEm ?? SUBTITLE_MAX_EM;
  const paceRate: Record<StoryboardBeat["delivery"]["pace"], number> = {
    fast: WECHAT_VIDEO_LIMITS.spokenCharsPerSecond * 1.12,
    medium: WECHAT_VIDEO_LIMITS.spokenCharsPerSecond,
    measured: WECHAT_VIDEO_LIMITS.spokenCharsPerSecond * 0.88,
  };
  const beatTimings: BeatTiming[] = [];
  const subtitles: SubtitleClip[] = [];
  let cursor = 0;

  for (let i = 0; i < beats.length; i++) {
    const beat = beats[i]!;
    const preSec = Math.max(i === 0 ? 0.15 : 0.12, (beat.delivery.pauseBeforeMs ?? 200) / 1000);
    const postSec = Math.max(i === beats.length - 1 ? 1.2 : 0.22, (beat.delivery.pauseAfterMs ?? 300) / 1000);
    const chars = Math.max(4, Array.from((beat.narrationSpoken || beat.narrationDisplay).trim()).length);
    const rate = paceRate[beat.delivery.pace] ?? WECHAT_VIDEO_LIMITS.spokenCharsPerSecond;
    const spokenSec = Math.max(1.8, chars / rate);
    const start = cursor;
    const audioStart = start + preSec;
    const audioEnd = audioStart + spokenSec;
    const end = audioEnd + postSec;
    beatTimings.push({ beatId: beat.id, start, end, audioStart, audioEnd });
    subtitles.push(
      ...estimateBeatSubtitles({
        beatId: beat.id,
        displayText: beat.narrationDisplay,
        highlightKeywords: beat.highlightKeywords,
        beatStartSec: audioStart,
        durationSec: spokenSec,
        maxEm,
      }),
    );
    cursor = end;
  }

  return { duration: Math.max(1, cursor), beats: beatTimings, subtitles };
}

/** Export the actual cut for copy review or editing without a second transcription. */
export function formatSubtitlesSrt(clips: readonly SubtitleClip[]): string {
  const timestamp = (sec: number) => new Date(Math.round(sec * 1000)).toISOString().slice(11, 23).replace(".", ",");
  return clips.map((clip, i) => [
    String(i + 1),
    `${timestamp(clip.start)} --> ${timestamp(clip.end)}`,
    clip.tokens.map((t) => t.text).join("").replace(/\s+/g, " ").trim(),
    "",
  ].join("\n")).join("\n");
}
