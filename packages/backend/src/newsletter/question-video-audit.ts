// Fact-grounding auditor, deterministic TTS pronunciation normalizer and 0-100 quality gate for the
// 视频号 one-question storyboard: is every name and number in the evidence, does the episode run
// question → belief → turn → explain → answer → caveat → takeaway, is it said in plain words, and does
// each beat put one thing on screen.
import {
  BEAT_SECTIONS,
  WECHAT_VIDEO_LIMITS,
  WECHAT_VIDEO_SERIES,
  sanitizeWechatShortTitle,
  type BeatSection,
  type ChapterTimestamp,
  type FactCheckCategory,
  type FactCheckClaim,
  type FactCheckReport,
  type FactCheckStatus,
  type PlatformPublishPack,
  type PronunciationHint,
  type QualityReport,
  type StoryRefAsset,
  type StoryboardBeat,
  type VisualBeatType,
  type WechatVideoStoryboard,
} from "@aihot/contracts/question-video";
import { ENTITIES, IDENTITY_LEXICON, PLAIN_TERMS } from "@aihot/industry/taxonomy";
import { SITE } from "@aihot/site";
import { sha256, stableJson } from "../lib/ids.ts";
import { entityNames } from "../editorial/vocabulary.ts";

export interface EvidenceCandidate {
  key: string;
  title: string;
  originalTitle?: string | null;
  body: string | null;
  comment: string | null;
  followUpNote?: string | null;
  related?: string[];
  sourceName: string;
  excerpt?: string | null;
  storyDigest?: string | null;
  factSummary?: string | null;
  evidenceQuote?: string | null;
  hotSourceNames?: string[];
  otherSources?: number;
  hotParticipantCount?: number | null;
  category?: string | null;
  tags?: string[];
  badNews: boolean;
}

export type ViolationKind =
  | "ungrounded_entity"
  | "ungrounded_number"
  | "ungrounded_stat"
  | "banned_hype"
  | "stale_opener"
  | "hook_weak"
  | "arc_broken"
  | "plain_speech"
  | "screen_focus"
  | "pacing_warning"
  | "safety_mismatch"
  | "keyword_mismatch"
  | "length_budget"
  | "gpu_budget"
  | "missing_payload"
  | "cliche_warning";

export interface AuditViolation {
  beatId: string; // Beat ID, or "cover" / "publishing" / "episode"
  field: string;
  kind: ViolationKind;
  hard: boolean;
  token?: string;
  detail: string;
}

export interface AuditResult {
  report: QualityReport;
  violations: AuditViolation[];
  hardViolations: AuditViolation[];
}

const COMPANY_GROUPS = Object.values(ENTITIES).map((e) => entityNames(e).map((n) => n.toLowerCase()));

/** Non-brand industry, hardware, metric and platform terms freely usable without appearing verbatim in source text. */
const VIDEO_PLAIN_TECH_TERMS = new Set<string>([
  ...PLAIN_TERMS.map((t) => t.toLowerCase()),
  SITE.name.toLowerCase(),
  "e/acc",
  "e-acc",
  "e-acc.ai",
  "agent", "agents", "app", "apps", "saas", "sdk", "cli", "ide", "mcp", "rag",
  "token", "tokens", "prompt", "prompts", "coding", "vibe", "aigc", "cto", "cfo",
  "coo", "vc", "arr", "dau", "mau", "kpi", "roi", "cpu", "npu", "tpu", "ram", "vram",
  "pc", "os", "ios", "mac", "web", "url", "http", "https", "html", "css", "json", "sql",
  "3d", "4k", "8k", "tts", "asr", "ui", "ux", "open", "pro", "max", "mini", "flash",
  "plus", "ultra", "lite", "nano", "turbo", "alpha", "beta", "gb", "tb", "mb", "kb",
  "ms", "fps", "hz", "khz", "db", "lufs", "mvp", "pr", "hr", "it", "ip", "b2b", "b2c", "vs",
  "ai", "api", "llm", "gpu", "agi", "ceo", "ipo", "io",
]);

const BAD_NEWS_RE = /事故|伤亡|死亡|身亡|自杀|轻生|裁员|起诉|诉讼|受害|泄露|入侵|攻击|中毒|疾病|癌症|伤害|欺诈|诈骗|去世|遇难|破产清算|breach|hacked|lawsuit|layoff|layoffs|suicide|casualty|fatal|mortality|victim/iu;
const BANNED_HYPE_RE = /[!！]|炸裂|颠覆|遥遥领先|王炸|震惊|史诗级|吊打|核弹|必看|全网刷屏|彻底变天/u;
const STALE_OPENER_RE = /^(?:各位)?(?:早上好|上午好|中午好|晚上好|大家好|哈喽|嗨|欢迎收看|欢迎来到|这里是[^，。]{0,12}早报|今天(?:我们)?(?:来)?(?:看看|聊聊|盘点|分享|说说|带你看|带你了解)(?:今天|今日|最新)?(?:的)?(?:AI|人工智能|科技)?(?:新闻|早报|热点|大事件|动态)|本期(?:AI|人工智能)?早报)/iu;
const ANALYST_CLICHE_RE = /值得关注|引发热议|意义重大|才是看点|迈出重要一步|开启新篇章|氛围编程|拆开揉碎|一期视频带你|话不多说|让我们开始|颠覆认知|彻底搞懂|底层逻辑|通俗易懂/u;
const ART_PROMPT_TEXT_RE = /\b(?:headline|title text|caption text|with text saying|readable text|typography overlay)\b/i;

const ASKS_RE = /[?？]|吗|呢|凭什么|为什么|为何|怎么|怎样|如何|多少|几[个次页行天年倍成]|谁|哪|是不是|能不能|会不会|该不该|要不要|值不值|靠什么|算不算/u;
const CONTRAST_RE = /但|可是|却|其实|不是|没有|并不|并没|反而|恰恰|偏偏|问题是|居然|竟然/u;
const BULLETIN_RE = /发布|推出|上线|宣布|开源|正式开放/u;
const EMPTY_QUESTION_RE = /^(?:对此|这事|那么)?(?:你们?|大家)(?:怎么看|觉得呢|站哪边|最关注哪(?:一)?条|怎么选|同意吗)[?？]*$/u;
const SIGN_OFF_RE = /关注我|点个?赞|转发给|评论区|订阅|明天见|下期见|我们下期|e-acc\.ai/iu;
const CLAUSE_SPLIT_RE = /[，。？！；：、,.?!;:\s]+/u;

/** An opening line a layperson would want answered: a question, or a fact that does not add up. */
function opensAQuestion(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  if (ASKS_RE.test(clean)) return true;
  return CONTRAST_RE.test(clean) && !BULLETIN_RE.test(clean);
}

/** Names and abbreviations a layperson has to carry: Latin words and model names, "AI" itself aside. */
function jargonTerms(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9.+/-]*(?: [A-Za-z0-9][A-Za-z0-9.+/-]*)*/g)) {
    const term = m[0].replace(/[.+/-]+$/, "").toLowerCase();
    if (term.length >= 2 && term !== "ai") out.add(term);
  }
  return [...out];
}

/** Figures as written, so "145 页" said twice counts once. */
function spokenFigures(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.replace(/(\d),(?=\d{3}\b)/g, "$1").matchAll(/(?<![A-Za-z0-9.-])\d+(?:\.\d+)?/g)) out.add(m[0]);
  return [...out];
}

export function isBadNewsEntry(input: { title: string; body?: string | null; excerpt?: string | null; tags?: string[] }): boolean {
  const hay = `${input.title}\n${input.body ?? ""}\n${(input.excerpt ?? "").slice(0, 500)}`;
  return BAD_NEWS_RE.test(hay);
}

// ── Deterministic TTS Pronunciation Normalizer ────────────────────────────────

const CHINESE_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];

function intToZh(n: number): string {
  if (!Number.isFinite(n) || n < 0 || n >= 10000) return String(n);
  if (n === 0) return "零";
  const units = ["", "十", "百", "千"];
  const digits = String(Math.floor(n)).split("").map(Number);
  let out = "";
  let zero = false;
  for (let i = 0; i < digits.length; i++) {
    const d = digits[i]!;
    const pos = digits.length - 1 - i;
    if (d === 0) {
      zero = true;
    } else {
      if (zero && out) out += "零";
      zero = false;
      if (d === 1 && pos === 1 && !out) out += "十";
      else out += CHINESE_DIGITS[d]! + units[pos]!;
    }
  }
  return out;
}

function decimalToZh(raw: string): string {
  const [intPart, fracPart] = raw.split(".");
  const intNum = Number(intPart);
  const intZh = Number.isFinite(intNum) && intNum < 10000 ? intToZh(intNum) : intPart!;
  if (!fracPart) return intZh;
  const fracZh = fracPart.split("").map((d) => CHINESE_DIGITS[Number(d)] ?? d).join("");
  return `${intZh}点${fracZh}`;
}

const FIXED_PRONUNCIATIONS: Array<[RegExp, string]> = [
  [/\be-acc\.ai\b/gi, "e acc 点 a i"],
  [/\be\/acc\b/gi, "e acc"],
  [/\bSQLite\b/gi, "S Q Lite"],
  [/\bAPI\b/g, "A P I"],
  [/\bAI\b/g, "A I"],
  [/\bCEO\b/g, "C E O"],
  [/\bCTO\b/g, "C T O"],
  [/\bGPU\b/g, "G P U"],
  [/\bCPU\b/g, "C P U"],
  [/\bLLM\b/g, "L L M"],
  [/\bAGI\b/g, "A G I"],
  [/\bMCP\b/g, "M C P"],
  [/\bRAG\b/g, "R A G"],
  [/\bNIST\b/g, "N I S T"],
  [/\bIPO\b/g, "I P O"],
  [/\bSaaS\b/gi, "S a a S"],
];

/**
 * Ensures `narrationSpoken` handles known ZH+EN tech traps (`128GB`, `71.8%`, `SQLite`, `e-acc.ai`)
 * and returns a clean deduplicated `pronunciationHints` list aligned to exact tokens in `narrationDisplay`.
 */
export function normalizePronunciation(
  displayText: string,
  givenSpoken?: string,
  givenHints?: PronunciationHint[],
): { narrationSpoken: string; pronunciationHints: PronunciationHint[] } {
  const hints = new Map<string, string>();
  for (const h of givenHints ?? []) {
    const d = h.display.trim();
    const s = h.spoken.trim();
    if (d && s && d !== s && displayText.includes(d)) hints.set(d, s);
  }

  let spoken = (givenSpoken?.trim() || displayText).replace(/\s+/g, " ").trim();
  const apply = (pattern: RegExp, toSpoken: (match: string, ...groups: string[]) => string) => {
    for (const m of displayText.matchAll(pattern)) {
      const token = m[0];
      const replacement = toSpoken(token, ...m.slice(1));
      if (replacement === token) continue;
      if (!hints.has(token)) hints.set(token, replacement);
      if (spoken.includes(token)) spoken = spoken.split(token).join(replacement);
    }
  };

  // Percentages: 71.8% -> 百分之七十一点八
  apply(/(\d+(?:\.\d+)?)%/g, (_m, num) => `百分之${decimalToZh(num!)}`);
  // Storage / memory units: 128GB -> 一百二十八 G, 2TB -> 2 T
  apply(/(\d+(?:\.\d+)?)\s*(GB|TB|MB)\b/gi, (_m, num, unit) => {
    const u = unit!.toUpperCase();
    const spokenUnit = u === "GB" ? "G" : u === "TB" ? "T" : "兆";
    return `${decimalToZh(num!)} ${spokenUnit}`;
  });
  // Version strings: V4.1 -> V 四点一
  apply(/\b([vV])(\d+\.\d+(?:\.\d+)?)\b/g, (_m, v, ver) => `${v!.toUpperCase()} ${ver!.split(".").map(decimalToZh).join("点")}`);
  // Fixed acronyms & brand URLs
  for (const [re, rep] of FIXED_PRONUNCIATIONS) apply(re, () => rep);

  // Keep only hints whose display token is in displayText and whose spoken form appears in spoken
  const finalHints = [...hints.entries()]
    .filter(([d, s]) => displayText.includes(d) && spoken.includes(s))
    .map(([display, spokenForm]) => ({ display, spoken: spokenForm }));

  return { narrationSpoken: spoken, pronunciationHints: finalHints };
}

// ── Numeric Canonicalizer (Fixes Arabic <-> Chinese / Unit Mismatch) ──────────

interface ParsedQuantity {
  raw: string;
  value: number;
  isPercent: boolean;
  significant: boolean;
}

const ZH_SIMPLE_NUM: Record<string, number> = {
  零: 0, 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
  十一: 11, 十二: 12, 二十: 20, 三十: 30, 五十: 50, 百: 100,
};

function scaleOf(unit: string): number {
  const u = unit.toLowerCase().trim();
  if (u === "亿") return 1e8;
  if (u === "万") return 1e4;
  if (u === "千" || u === "k" || u === "thousand") return 1e3;
  if (u === "百万" || u === "m" || u === "million") return 1e6;
  if (u === "十亿" || u === "b" || u === "bn" || u === "billion") return 1e9;
  if (u === "万亿" || u === "t" || u === "trillion") return 1e12;
  return 1;
}

export function extractQuantities(text: string): ParsedQuantity[] {
  const out: ParsedQuantity[] = [];
  const cleaned = text
    .replace(/(\d),(?=\d{3}\b)/g, "$1")
    // A range names its unit once, after the upper bound ("53–96%"): the lower bound carries it too.
    .replace(/(\d+(?:\.\d+)?)(\s*[-–—~～至到]\s*)(?=\d+(?:\.\d+)?\s*(%|万亿|十亿|百万|亿|万|千))/g, "$1$3$2");

  // Arabic numbers with optional percent or scale unit
  const arabicRe = /(?<![A-Za-z0-9.])(\d+(?:\.\d+)?)\s*(%|亿|万亿|万|百万|十亿|千|billion|million|thousand|bn|[MBKmbk](?![A-Za-z]))?/g;
  for (const m of cleaned.matchAll(arabicRe)) {
    const raw = m[0].trim();
    const num = Number(m[1]);
    if (!Number.isFinite(num)) continue;
    const unit = (m[2] ?? "").trim();
    const isPercent = unit === "%";
    const scale = isPercent ? 1 : scaleOf(unit);
    const value = num * scale;
    const digitsOnly = m[1]!.replace(".", "");
    const significant = isPercent || scale > 1 || m[1]!.includes(".") || digitsOnly.length >= 3;
    out.push({ raw, value, isPercent, significant });
  }

  // Chinese scaled numbers: 一亿, 两百万, 五万, 一半
  const zhRe = /(十一|十二|二十|三十|五十|[一两二三四五六七八九十])\s*(万亿|十亿|百万|亿|万|千)/g;
  for (const m of cleaned.matchAll(zhRe)) {
    const base = ZH_SIMPLE_NUM[m[1]!];
    if (base === undefined) continue;
    const value = base * scaleOf(m[2]!);
    out.push({ raw: m[0], value, isPercent: false, significant: true });
  }
  if (/一半/.test(cleaned)) out.push({ raw: "一半", value: 50, isPercent: true, significant: true });
  if (/(?:归零|清零|免费|取消.{0,12}(?:分成|变现|收益|费用)|demonetiz\w*|no\s+longer\s+eligible|\bzero\b|\bfree\b)/i.test(cleaned)) {
    out.push({ raw: "0%", value: 0, isPercent: true, significant: false });
    out.push({ raw: "0", value: 0, isPercent: false, significant: false });
  }
  return out;
}

function quantityGrounded(q: ParsedQuantity, corpusQuantities: ParsedQuantity[]): boolean {
  return corpusQuantities.some((cq) => q.isPercent === cq.isPercent && (
    q.value === cq.value || (q.isPercent && Number.isInteger(q.value) && Math.round(cq.value) === q.value)
  ));
}

// ── Layered Fact-Grounding Auditor (All 7 Legacy Bugs Fixed) ──────────────────

export function buildCandidateCorpus(c: EvidenceCandidate): string {
  return [
    c.title,
    c.originalTitle ?? "",
    c.body ?? "",
    c.comment ?? "",
    c.followUpNote ?? "",
    ...(c.related ?? []),
    c.sourceName,
    ...(c.hotSourceNames ?? []),
    c.excerpt ?? "",
    c.storyDigest ?? "",
    c.factSummary ?? "",
    c.evidenceQuote ?? "",
    c.otherSources ? `${c.otherSources} ${c.otherSources + 1} 家信源` : "",
    c.hotParticipantCount ? `${c.hotParticipantCount} 位参与者` : "",
  ].filter(Boolean).join("\n");
}

function normalizeForLookup(s: string): string {
  return s.toLowerCase().replace(/[·•・._-]+/g, " ").replace(/\s+/g, " ");
}

/**
 * Checks whether `text` introduces any ungrounded company/brand, capitalized Latin proper noun, or
 * significant figure absent from `corpus`. Returns structured violations rather than an opaque boolean.
 */
export function auditTextGrounding(
  text: string,
  corpus: string,
  beatId: string,
  field: string,
): AuditViolation[] {
  const clean = text.trim();
  if (!clean) return [];

  const violations: AuditViolation[] = [];
  const knownLower = corpus.toLowerCase();
  const knownFlat = normalizeForLookup(corpus);
  const knownCompact = knownLower.replace(/[^a-z0-9\p{Script=Han}]+/gu, "");

  // 1. Known companies/brands in ENTITIES (either language alias match)
  const knownCompanies = COMPANY_GROUPS.filter((names) =>
    names.some((n) => knownLower.includes(n) || knownFlat.includes(normalizeForLookup(n))),
  );
  const lower = clean.toLowerCase();
  for (const names of COMPANY_GROUPS) {
    const hanAlias = names.find((n) => /\p{Script=Han}/u.test(n) && lower.includes(n));
    if (hanAlias && !knownCompanies.includes(names)) {
      violations.push({
        beatId, field, kind: "ungrounded_entity", hard: true, token: hanAlias,
        detail: `提到了原文证据中不存在的公司/主体「${hanAlias}」`,
      });
    }
  }

  // 2. Identity lexicon brand patterns (catches Suno, Midjourney, Cursor, etc. even in English)
  for (const entry of IDENTITY_LEXICON) {
    const inText = entry.patterns.some((p) => p.test(clean));
    if (!inText) continue;
    const inCorpus = entry.patterns.some((p) => p.test(corpus));
    if (!inCorpus) {
      violations.push({
        beatId, field, kind: "ungrounded_entity", hard: true, token: entry.name,
        detail: `提到了原文证据中未出现的品牌/模型「${entry.name}」`,
      });
    }
  }

  // 3. Capitalized or numbered Latin tokens (with Chinese sentence-start exemption & unit/separator tolerance)
  const named = (token: string): boolean => {
    const t = token.toLowerCase();
    if (VIDEO_PLAIN_TECH_TERMS.has(t)) return true;
    // Strip glued leading digits like 128GB -> gb
    const unitTail = t.replace(/^\d+(?:\.\d+)?/, "");
    if (unitTail && unitTail !== t && VIDEO_PLAIN_TECH_TERMS.has(unitTail)) return true;
    if (knownLower.includes(t)) return true;
    const flat = normalizeForLookup(t);
    if (knownFlat.includes(flat)) return true;
    const compact = t.replace(/[^a-z0-9]+/g, "");
    if (compact.length >= 2 && knownCompact.includes(compact)) return true;
    // Version token like V4.1 -> check 4.1
    const verTail = /^v(\d+(?:\.\d+)+)$/i.exec(t)?.[1];
    if (verTail && knownLower.includes(verTail)) return true;
    if (knownCompanies.some((names) => names.includes(t))) return true;
    return false;
  };

  for (const m of clean.matchAll(/[A-Za-z][A-Za-z0-9.+-]*/g)) {
    const raw = m[0];
    const prefix = clean.slice(0, m.index);
    // Exempt plain sentence-initial English words after English OR Chinese sentence end
    if (/^[A-Z][a-z]+$/.test(raw) && /(?:^|(?:[.!?]["'”’)]*\s+|[。！？]\s*))$/.test(prefix)) continue;
    const w = raw.replace(/[.+-]+$/, "");
    if (!/[A-Z0-9]/.test(w)) continue;
    if (w.length === 1) continue; // Single letter (e.g. A/B stance or phonetic split)
    if (!named(w)) {
      violations.push({
        beatId, field, kind: "ungrounded_entity", hard: true, token: w,
        detail: `英文专有名词或代号「${w}」未出现在原文证据中`,
      });
    }
  }

  // 4. Significant quantities (normalized across Arabic, Chinese 亿/万/一半, and English M/B/K)
  const corpusQuantities = extractQuantities(corpus);
  for (const q of extractQuantities(clean)) {
    if (!q.significant) continue;
    if (!quantityGrounded(q, corpusQuantities)) {
      const kind: ViolationKind = field.startsWith("metric") || field.startsWith("comparison") ? "ungrounded_stat" : "ungrounded_number";
      violations.push({
        beatId, field, kind, hard: true, token: q.raw,
        detail: `数字「${q.raw}」在原文证据中找不到依据`,
      });
    }
  }

  return deduplicateViolations(violations);
}

function deduplicateViolations(list: AuditViolation[]): AuditViolation[] {
  const seen = new Set<string>();
  return list.filter((v) => {
    const k = `${v.beatId}:${v.field}:${v.kind}:${v.token ?? v.detail}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const charLen = (s: string) => Array.from(s.trim()).length;
/** What a cover can carry at thumbnail size in the feed; the prompt asks for 8–16. */
const COVER_GLANCE_CHARS = 16;

/** The card each fixed section is shown on; `turn` and `explain` choose among the other types. */
const SECTION_CARD: Partial<Record<BeatSection, VisualBeatType>> = {
  question: "question_card",
  belief: "belief_card",
  answer: "answer_card",
  caveat: "caveat_card",
  takeaway: "takeaway_card",
};
const SECTION_LABEL: Record<BeatSection, string> = {
  question: "问题",
  belief: "直觉答案",
  turn: "转折",
  explain: "解释",
  answer: "答案",
  caveat: "边界",
  takeaway: "带走的一句",
};

function headlineMax(type: VisualBeatType): number {
  if (type === "question_card") return WECHAT_VIDEO_LIMITS.questionMax;
  if (type === "answer_card") return WECHAT_VIDEO_LIMITS.answerMax;
  if (type === "takeaway_card") return WECHAT_VIDEO_LIMITS.takeawayMax;
  return WECHAT_VIDEO_LIMITS.headlineMax;
}

/** Time the voice takes over a beat's words: what is read aloud, without spaces and punctuation. */
const spokenSeconds = (b: StoryboardBeat) =>
  charLen((b.narrationSpoken || b.narrationDisplay).replace(/[\s\p{P}]+/gu, "")) / WECHAT_VIDEO_LIMITS.spokenCharsPerSecond;
const beatSeconds = (b: StoryboardBeat) => spokenSeconds(b) + (b.delivery.pauseBeforeMs + b.delivery.pauseAfterMs) / 1000;

/**
 * Runs the complete zero-LLM editorial quality & fact-grounding gate over a storyboard.
 */
export function auditStoryboard(
  storyboard: WechatVideoStoryboard,
  candidates: ReadonlyMap<string, EvidenceCandidate>,
  episodeMeta: { date: string; issueNumber: number; site: string },
): AuditResult {
  const violations: AuditViolation[] = [];
  const [, month, day] = episodeMeta.date.split("-").map(Number);
  const episodeHeader = `${episodeMeta.date} ${month}月${day}日 ${month}.${day} 第${episodeMeta.issueNumber}期 ${episodeMeta.site} ${SITE.name} ${WECHAT_VIDEO_SERIES} e/acc`;
  const episodeCorpus = [episodeHeader, ...[...candidates.values()].map(buildCandidateCorpus)].join("\n\n");
  const beats = storyboard.beats;

  // What happened in the news is checked against that item alone; the conclusion may draw on all of it.
  const corpusForBeat = (beat: StoryboardBeat): string => {
    const cand = beat.entryKey ? candidates.get(beat.entryKey) : undefined;
    if (!cand || beat.section === "answer" || beat.section === "caveat" || beat.section === "takeaway") return episodeCorpus;
    return buildCandidateCorpus(cand);
  };

  // ── Spine & cover ──
  for (const field of ["question", "belief", "answer", "takeaway"] as const) {
    violations.push(...auditTextGrounding(storyboard[field], episodeCorpus, "episode", field));
  }
  const cover = storyboard.cover.headline;
  violations.push(...auditTextGrounding(cover, episodeCorpus, "cover", "cover.headline"));
  if (BANNED_HYPE_RE.test(cover)) {
    violations.push({ beatId: "cover", field: "cover.headline", kind: "banned_hype", hard: true, detail: "封面标题含感叹号或禁用营销词" });
  }
  if (charLen(cover) > WECHAT_VIDEO_LIMITS.questionMax) {
    violations.push({ beatId: "cover", field: "cover.headline", kind: "length_budget", hard: true, detail: `封面标题超过 ${WECHAT_VIDEO_LIMITS.questionMax} 字` });
  }
  const coverLong = charLen(cover) > COVER_GLANCE_CHARS && charLen(cover) <= WECHAT_VIDEO_LIMITS.questionMax;
  if (coverLong) {
    violations.push({ beatId: "cover", field: "cover.headline", kind: "screen_focus", hard: false, detail: `封面标题有 ${charLen(cover)} 个字，缩略图上一眼读不完；压到 ${COVER_GLANCE_CHARS} 个字以内` });
  }
  if (storyboard.cover.highlightWord && !cover.includes(storyboard.cover.highlightWord)) {
    violations.push({ beatId: "cover", field: "cover.highlightWord", kind: "keyword_mismatch", hard: true, token: storyboard.cover.highlightWord, detail: "封面高亮词不是封面标题的子串" });
  }

  // ── Arc: one question, answered in order ──
  const arc = (beatId: string, hard: boolean, detail: string) =>
    violations.push({ beatId, field: "section", kind: "arc_broken", hard, detail });
  const bySection = new Map<BeatSection, StoryboardBeat[]>(BEAT_SECTIONS.map((sec) => [sec, []]));
  let lastRank = -1;
  for (const b of beats) {
    bySection.get(b.section)!.push(b);
    const rank = BEAT_SECTIONS.indexOf(b.section);
    if (rank < lastRank) arc(b.id, true, `「${SECTION_LABEL[b.section]}」排在了它后面的段落之后，顺序必须是 问题→直觉答案→转折→解释→答案→边界→带走的一句`);
    lastRank = Math.max(lastRank, rank);
    const card = SECTION_CARD[b.section];
    if (card && b.type !== card) arc(b.id, true, `「${SECTION_LABEL[b.section]}」这一拍必须用 ${card}`);
    if (!card && Object.values(SECTION_CARD).includes(b.type)) arc(b.id, true, `${b.type} 只能用在它自己的段落，不能放进「${SECTION_LABEL[b.section]}」`);
  }
  for (const sec of ["question", "belief", "answer", "takeaway"] as const) {
    const n = bySection.get(sec)!.length;
    if (n !== 1) arc("episode", true, `「${SECTION_LABEL[sec]}」必须正好 1 拍（现在 ${n} 拍）`);
  }
  for (const sec of ["turn", "explain"] as const) {
    if (bySection.get(sec)!.length === 0) arc("episode", true, `缺少「${SECTION_LABEL[sec]}」`);
  }
  if (bySection.get("caveat")!.length === 0) arc("episode", false, "缺少「边界」：说出这个答案在什么条件下不成立，或者材料没有说的部分");
  if (bySection.get("caveat")!.length > 1) arc("episode", true, "「边界」最多 1 拍");
  if (beats.length < WECHAT_VIDEO_LIMITS.minBeats || beats.length > WECHAT_VIDEO_LIMITS.maxBeats) {
    arc("episode", true, `全片 ${beats.length} 拍，应在 ${WECHAT_VIDEO_LIMITS.minBeats}–${WECHAT_VIDEO_LIMITS.maxBeats} 拍之间`);
  }

  const questionBeat = bySection.get("question")![0];
  const turnBeat = bySection.get("turn")![0];
  const takeawayBeat = bySection.get("takeaway")![0];

  if (turnBeat && !CONTRAST_RE.test(turnBeat.narrationDisplay)) {
    arc(turnBeat.id, false, "转折没有转：用“但”摆出和直觉答案对不上的那个事实");
  }
  if (takeawayBeat) {
    if (/[?？]/.test(`${takeawayBeat.headline}${takeawayBeat.narrationDisplay}`)) {
      arc(takeawayBeat.id, false, "结尾停在一个判断上，不要用问句收尾；想问观众的话放进置顶评论");
    }
    if (SIGN_OFF_RE.test(takeawayBeat.narrationDisplay)) {
      violations.push({ beatId: takeawayBeat.id, field: "narrationDisplay", kind: "cliche_warning", hard: false, detail: "结尾说完那一句就停，不求关注、不念网址、不告别" });
    }
  }

  // ── Beat-by-beat checks ──
  let brollCount = 0;
  let artCount = 0;
  let clicheCount = 0;
  let longClauseBeats = 0;
  let overLimitText = 0;
  const focus = (beatId: string, field: string, detail: string) => {
    overLimitText++;
    violations.push({ beatId, field, kind: "screen_focus", hard: false, detail });
  };

  for (const b of beats) {
    const corpus = corpusForBeat(b);
    const cand = b.entryKey ? candidates.get(b.entryKey) : undefined;
    const displayLen = charLen(b.narrationDisplay);

    // Grounding across narration + visible copy + structured payloads
    violations.push(...auditTextGrounding(b.narrationDisplay, corpus, b.id, "narrationDisplay"));
    if (b.headline) violations.push(...auditTextGrounding(b.headline, corpus, b.id, "headline"));
    if (b.sourceEvidence?.highlightExcerpt) violations.push(...auditTextGrounding(b.sourceEvidence.highlightExcerpt, corpus, b.id, "sourceEvidence.highlightExcerpt"));
    if (b.metric) {
      // `guess` is the viewer's wrong guess, not a claim.
      violations.push(...auditTextGrounding(`${b.metric.value}${b.metric.unit ?? ""} ${b.metric.label}`, corpus, b.id, "metric"));
    }
    if (b.comparison) {
      violations.push(...auditTextGrounding(`${b.comparison.beforeText} ${b.comparison.afterText}`, corpus, b.id, "comparison"));
    }
    for (const step of b.steps ?? []) {
      violations.push(...auditTextGrounding(`${step.label} ${step.note ?? ""}`, corpus, b.id, "steps"));
    }

    // Wording and bad-news safety
    if (BANNED_HYPE_RE.test(b.narrationDisplay) || BANNED_HYPE_RE.test(b.headline)) {
      violations.push({ beatId: b.id, field: "narrationDisplay", kind: "banned_hype", hard: true, detail: "包含感叹号或禁用营销词" });
    }
    if (ANALYST_CLICHE_RE.test(b.narrationDisplay)) {
      clicheCount++;
      violations.push({ beatId: b.id, field: "narrationDisplay", kind: "cliche_warning", hard: false, detail: "口播含分析师套话或生硬机翻词" });
    }
    if (cand?.badNews && (b.delivery.emotion === "deadpan_wry" || b.colorMood === "wry_contrast")) {
      violations.push({ beatId: b.id, field: "delivery.emotion", kind: "safety_mismatch", hard: true, detail: "坏消息/事故/诉讼/裁员条目禁止使用调侃语气" });
    }
    if (displayLen > WECHAT_VIDEO_LIMITS.narrationMax) {
      violations.push({ beatId: b.id, field: "narrationDisplay", kind: "length_budget", hard: true, detail: `单拍口播 ${displayLen} 字，超过 ${WECHAT_VIDEO_LIMITS.narrationMax} 字：一拍只说一件事，拆开` });
    }
    if (b.narrationDisplay.split(CLAUSE_SPLIT_RE).some((clause) => charLen(clause) > 24)) {
      longClauseBeats++;
      violations.push({ beatId: b.id, field: "narrationDisplay", kind: "plain_speech", hard: false, detail: "有一句超过 24 个字没有停顿，念出来听不清，拆成短句" });
    }

    // One thing on screen
    const limit = headlineMax(b.type);
    if (charLen(b.headline) > limit) focus(b.id, "headline", `屏幕上那一行字有 ${charLen(b.headline)} 个字，${b.type} 最多 ${limit} 个字`);
    if (!b.headline.trim() && b.type !== "picture_beat" && b.type !== "number_reveal" && b.type !== "contrast_pair") {
      violations.push({ beatId: b.id, field: "headline", kind: "missing_payload", hard: true, detail: `${b.type} 缺少屏幕上的那一行字` });
    }
    if (b.type === "number_reveal") {
      if (!b.metric) violations.push({ beatId: b.id, field: "metric", kind: "missing_payload", hard: true, detail: "number_reveal 缺少 metric" });
      else if (charLen(b.metric.label) > 12) focus(b.id, "metric.label", "数字的说明超过 12 个字");
    }
    if (b.type === "contrast_pair") {
      if (!b.comparison) violations.push({ beatId: b.id, field: "comparison", kind: "missing_payload", hard: true, detail: "contrast_pair 缺少 comparison" });
      else if (charLen(b.comparison.beforeText) > 12 || charLen(b.comparison.afterText) > 12) focus(b.id, "comparison", "对位的两边各不超过 12 个字");
    }
    if (b.type === "mechanism_steps") {
      const steps = b.steps ?? [];
      if (steps.length < WECHAT_VIDEO_LIMITS.stepsMin) {
        violations.push({ beatId: b.id, field: "steps", kind: "missing_payload", hard: true, detail: `mechanism_steps 需要 ${WECHAT_VIDEO_LIMITS.stepsMin}–${WECHAT_VIDEO_LIMITS.stepsMax} 步` });
      } else if (steps.some((st) => charLen(st.label) > WECHAT_VIDEO_LIMITS.stepLabelMax)) {
        focus(b.id, "steps", `每一步的标签不超过 ${WECHAT_VIDEO_LIMITS.stepLabelMax} 个字`);
      }
    }
    if (b.type === "picture_beat" && b.visualIntent.kind === "procedural" && !b.headline.trim()) {
      violations.push({ beatId: b.id, field: "visualIntent", kind: "missing_payload", hard: true, detail: "picture_beat 既没有画面也没有字，会是一张空屏" });
    }

    for (const kw of b.highlightKeywords) {
      if (!b.narrationDisplay.includes(kw)) {
        violations.push({ beatId: b.id, field: "highlightKeywords", kind: "keyword_mismatch", hard: true, token: kw, detail: `高亮词「${kw}」不在 narrationDisplay 中` });
      }
    }
    if (b.visualIntent.kind === "broll_video") brollCount++;
    if (b.visualIntent.kind === "editorial_art") artCount++;
    if (b.visualIntent.prompt && ART_PROMPT_TEXT_RE.test(b.visualIntent.prompt)) {
      violations.push({ beatId: b.id, field: "visualIntent.prompt", kind: "cliche_warning", hard: false, detail: "AI 画面提示词疑似要求渲染文字" });
    }
  }

  if (brollCount > WECHAT_VIDEO_LIMITS.brollMax) {
    violations.push({ beatId: "episode", field: "visualIntent.kind", kind: "gpu_budget", hard: true, detail: `broll_video 数量为 ${brollCount}，超出预算上限 ${WECHAT_VIDEO_LIMITS.brollMax}` });
  }
  if (artCount > WECHAT_VIDEO_LIMITS.editorialArtMax - 1) {
    violations.push({ beatId: "episode", field: "visualIntent.kind", kind: "gpu_budget", hard: true, detail: `beat 级 editorial_art 数量为 ${artCount}，超出预算上限 ${WECHAT_VIDEO_LIMITS.editorialArtMax - 1}（另保留 1 张给封面）` });
  }

  // ── The question: asked at second zero, in a layperson's words ──
  let questionStale = false;
  let questionNotAsked = false;
  let questionSlow = false;
  let questionJargon = false;
  if (questionBeat) {
    const text = questionBeat.narrationDisplay.trim();
    const sec = spokenSeconds(questionBeat);
    if (STALE_OPENER_RE.test(text)) {
      questionStale = true;
      violations.push({ beatId: questionBeat.id, field: "narrationDisplay", kind: "stale_opener", hard: true, detail: "开口用了寒暄或栏目名；第一句就是问题" });
    } else if (!opensAQuestion(text)) {
      questionNotAsked = true;
      violations.push({ beatId: questionBeat.id, field: "narrationDisplay", kind: "hook_weak", hard: false, detail: "开口不是一个问题，也不是一件说不通的事。不要先报谁发布了什么，直接问外行会问的那一句。" });
    }
    if (charLen(text) > WECHAT_VIDEO_LIMITS.questionMax + 8) {
      violations.push({ beatId: questionBeat.id, field: "narrationDisplay", kind: "length_budget", hard: true, detail: `开口这一句有 ${charLen(text)} 个字，问题不超过 ${WECHAT_VIDEO_LIMITS.questionMax} 个字` });
    }
    if (sec > WECHAT_VIDEO_LIMITS.hookWarnMaxSec) {
      questionSlow = true;
      violations.push({ beatId: questionBeat.id, field: "narrationDisplay", kind: "hook_weak", hard: false, detail: `问题预估要念 ${sec.toFixed(1)}s，超过 ${WECHAT_VIDEO_LIMITS.hookWarnMaxSec}s（目标 ≤ ${WECHAT_VIDEO_LIMITS.hookTargetMaxSec}s）` });
    }
    if (jargonTerms(text).length > 1) {
      questionJargon = true;
      violations.push({ beatId: questionBeat.id, field: "narrationDisplay", kind: "plain_speech", hard: false, detail: "问题里的专有名词和缩写多于一个，外行第一句就听不懂" });
    }
  }

  // ── Plain speech across the episode ──
  const allNarration = beats.map((b) => b.narrationDisplay).join("\n");
  const jargon = jargonTerms(allNarration);
  const figures = spokenFigures(allNarration);
  const jargonOver = jargon.length > WECHAT_VIDEO_LIMITS.jargonMax;
  const figuresOver = figures.length > WECHAT_VIDEO_LIMITS.numbersMax;
  if (jargonOver) {
    violations.push({ beatId: "episode", field: "beats", kind: "plain_speech", hard: false, detail: `全片出现 ${jargon.length} 个专有名词或缩写（${jargon.slice(0, 6).join("、")}），最多 ${WECHAT_VIDEO_LIMITS.jargonMax} 个：次要的换成大白话` });
  }
  if (figuresOver) {
    violations.push({ beatId: "episode", field: "beats", kind: "plain_speech", hard: false, detail: `全片念了 ${figures.length} 个数字（${figures.slice(0, 6).join("、")}），最多 ${WECHAT_VIDEO_LIMITS.numbersMax} 个：只留让人记得住的` });
  }

  // ── Pacing ──
  const estimatedDurationSec = Math.round(beats.reduce((sum, b) => sum + beatSeconds(b), 0));
  const secondsBefore = (target: StoryboardBeat | undefined) => {
    let sum = 0;
    for (const b of beats) {
      if (b === target) break;
      sum += beatSeconds(b);
    }
    return sum;
  };
  const turnAtSec = turnBeat ? secondsBefore(turnBeat) : 0;
  const turnLate = turnAtSec > WECHAT_VIDEO_LIMITS.turnByMaxSec;
  if (turnLate) {
    violations.push({ beatId: turnBeat!.id, field: "beats", kind: "pacing_warning", hard: false, detail: `转折在第 ${turnAtSec.toFixed(1)}s 才开始，要在 ${WECHAT_VIDEO_LIMITS.turnByMaxSec}s 之内：压短问题和直觉答案` });
  }
  if (estimatedDurationSec > WECHAT_VIDEO_LIMITS.pacingWarnMaxSec) {
    violations.push({
      beatId: "episode",
      field: "beats",
      kind: "pacing_warning",
      hard: false,
      detail: `全片预估 ${estimatedDurationSec}s，超过 ${WECHAT_VIDEO_LIMITS.pacingWarnMaxSec}s，压到 ${WECHAT_VIDEO_LIMITS.targetMinSec}–${WECHAT_VIDEO_LIMITS.targetMaxSec}s（约 200–300 字）`,
    });
  }

  // ── The question left for the comments ──
  const debate = storyboard.publishing.debateQuestion.replace(/[\s，,。]/gu, "");
  if (!/[?？]/.test(debate) || EMPTY_QUESTION_RE.test(debate)) {
    violations.push({ beatId: "publishing", field: "publishing.debateQuestion", kind: "cliche_warning", hard: false, detail: "留给评论区的问题别只问「你怎么看」，要让两边都有站得住的立场。" });
  }

  // ── 0–100 Deterministic Quality Rubric ──
  const deduped = deduplicateViolations(violations);
  const hardViolations = deduped.filter((v) => v.hard);
  const countHard = (...kinds: ViolationKind[]) => hardViolations.filter((v) => kinds.includes(v.kind)).length;
  const softArc = deduped.filter((v) => v.kind === "arc_broken" && !v.hard).length;

  const questionStrength = Math.max(
    0,
    20
      - (questionBeat ? 0 : 20)
      - (questionStale ? 15 : 0)
      - (questionNotAsked ? 8 : 0)
      - (questionSlow ? 5 : 0)
      - (questionJargon ? 4 : 0)
      - (charLen(cover) > COVER_GLANCE_CHARS ? 3 : 0),
  );
  const arcCompleteness = Math.max(0, 25 - countHard("arc_broken") * 10 - softArc * 5 - (turnLate ? 5 : 0));
  const durationOff = estimatedDurationSec < 40 || estimatedDurationSec > WECHAT_VIDEO_LIMITS.pacingWarnMaxSec;
  const plainSpeech = Math.max(
    0,
    20
      - countHard("banned_hype") * 8
      - clicheCount * 3
      - (jargonOver ? 4 : 0)
      - (figuresOver ? 4 : 0)
      - Math.min(6, longClauseBeats * 2)
      - (durationOff ? 5 : 0),
  );
  const screenFocus = Math.max(0, 15 - countHard("gpu_budget", "missing_payload", "keyword_mismatch") * 5 - Math.min(8, overLimitText * 2));
  const factGrounding = Math.max(0, 20 - countHard("ungrounded_entity", "ungrounded_number", "ungrounded_stat") * 10);
  const overallScore = questionStrength + arcCompleteness + plainSpeech + screenFocus + factGrounding;

  return {
    report: {
      overallScore,
      dimensions: { questionStrength, arcCompleteness, plainSpeech, screenFocus, factGrounding },
      hardViolations: hardViolations.map((v) => `[${v.beatId}:${v.field}] ${v.detail}`),
      warnings: deduped.filter((v) => !v.hard).map((v) => `[${v.beatId}:${v.field}] ${v.detail}`),
      repairedBeats: [],
      estimatedDurationSec,
    },
    violations: deduped,
    hardViolations,
  };
}

/** Soft findings that are worth one rewrite even when nothing is a hard error. */
const REWRITE_KINDS: ReadonlySet<ViolationKind> = new Set(["hook_weak", "arc_broken", "plain_speech", "screen_focus", "pacing_warning"]);

/** What a repair pass should be asked to fix; empty when the storyboard can go out as it is. */
export function repairIssues(audit: AuditResult): AuditViolation[] {
  return audit.violations.filter((v) => v.hard || REWRITE_KINDS.has(v.kind) || v.field === "publishing.debateQuestion");
}

/**
 * Deterministic post-repair safety clamp: enforces GPU budget, keyword substring invariants,
 * no exclamation marks, and a sober voice on bad news. It never rewrites what a beat says.
 */
export function applyFinalSafetyGuards(
  storyboard: WechatVideoStoryboard,
  candidates: ReadonlyMap<string, EvidenceCandidate>,
): WechatVideoStoryboard {
  const stripBang = (s: string) => s.replace(/[!！]+/g, "。").replace(/。{2,}/g, "。").trim();
  const stripLine = (s: string) => stripBang(s).replace(/。$/, "");

  let brollUsed = 0;
  let artUsed = 0;

  const cleanCover = {
    ...storyboard.cover,
    headline: Array.from(stripLine(storyboard.cover.headline)).slice(0, WECHAT_VIDEO_LIMITS.questionMax).join(""),
  };
  if (cleanCover.highlightWord && !cleanCover.headline.includes(cleanCover.highlightWord)) {
    delete cleanCover.highlightWord;
  }

  const beats = storyboard.beats.map((raw): StoryboardBeat => {
    const cand = raw.entryKey ? candidates.get(raw.entryKey) : undefined;
    const display = stripBang(raw.narrationDisplay);
    const { narrationSpoken, pronunciationHints } = normalizePronunciation(
      display,
      stripBang(raw.narrationSpoken || display),
      raw.pronunciationHints,
    );
    const highlightKeywords = raw.highlightKeywords
      .filter((kw) => kw.trim() && display.includes(kw.trim()))
      .slice(0, WECHAT_VIDEO_LIMITS.maxKeywords);

    let visualIntent = { ...raw.visualIntent };
    const withoutArt = () => {
      const { prompt: _prompt, motionPrompt: _motion, ...rest } = visualIntent;
      return { ...rest, kind: "procedural" as const };
    };
    if (visualIntent.kind === "broll_video") {
      if (brollUsed < WECHAT_VIDEO_LIMITS.brollMax && visualIntent.prompt) {
        brollUsed++;
      } else if (artUsed < WECHAT_VIDEO_LIMITS.editorialArtMax - 1 && visualIntent.prompt) {
        artUsed++;
        const { motionPrompt: _motion, ...rest } = visualIntent;
        visualIntent = { ...rest, kind: "editorial_art" };
      } else {
        visualIntent = withoutArt();
      }
    } else if (visualIntent.kind === "editorial_art") {
      if (artUsed < WECHAT_VIDEO_LIMITS.editorialArtMax - 1 && visualIntent.prompt) artUsed++;
      else visualIntent = withoutArt();
    }

    return {
      ...raw,
      headline: stripLine(raw.headline),
      colorMood: cand?.badNews && raw.colorMood === "wry_contrast" ? "cool_analytical" : raw.colorMood,
      narrationDisplay: display,
      narrationSpoken,
      pronunciationHints,
      highlightKeywords,
      delivery: cand?.badNews ? { ...raw.delivery, emotion: "sober_factual" } : raw.delivery,
      visualIntent,
    };
  });

  return {
    ...storyboard,
    question: stripLine(storyboard.question),
    belief: stripLine(storyboard.belief),
    answer: stripLine(storyboard.answer),
    takeaway: stripLine(storyboard.takeaway),
    cover: cleanCover,
    beats,
  };
}

// ── 5-Second Fact-Check Red-Flag Extractor ────────────────────────────────────

export type FactCheckSourceItem =
  | EvidenceCandidate
  | {
      key?: string;
      entryKey?: string;
      title?: string | null;
      originalTitle?: string | null;
      body?: string | null;
      summary?: string | null;
      comment?: string | null;
      excerpt?: string | null;
      storyDigest?: string | null;
      factSummary?: string | null;
      evidenceQuote?: string | null;
      sourceName?: string | null;
      followUpNote?: string | null;
      related?: string[];
    };

const FC_CURRENCY_RE =
  /(?:\$|US\$|USD\s*|￥|¥|€|£)\s*\d+(?:[.,]\d+)?\s*(?:[BMKTbmkt]|万亿|十亿|百万|亿|万|千|million|billion|trillion)?|\d+(?:[.,]\d+)?\s*(?:万亿|十亿|百万|亿|万|千)?\s*(?:美元|美金|人民币|元|欧元|英镑|美分)/gu;

const FC_VERSION_RE =
  /\b(?:(?:GPT|Claude|Gemini|DeepSeek|Qwen|Llama|Mistral|Grok|Sora|Veo|Kling|Flux|Nano\s+Banana|RTX|GTX|H\d{2,3}|B\d{2,3}|A\d{2,3}|M\d)[A-Za-z0-9.+-]*(?:\s+[-vV]?\d+(?:\.\d+)*[A-Za-z]?)?|[A-Za-z][A-Za-z0-9]*[-vV]\d+(?:\.\d+)*[A-Za-z]?|v\d+(?:\.\d+)+|\d+(?:\.\d+)?[BM])\b/g;

const FC_NUMBER_RE =
  /\d+(?:[.,]\d+)?\s*(?:%|GB|TB|MB|KB|ms|fps|Hz|kHz|x|X|倍|万亿|十亿|百万|亿|万|千|个|家|条|款|人|次|秒|分钟|小时|天|个月|年)?|百分之(?:[一二三四五六七八九十百千万零点两]+|\d+(?:\.\d+)?)|(?:十一|十二|二十|三十|五十|[一两二三四五六七八九十])\s*(?:万亿|十亿|百万|亿|万|千|倍)|一半|三分之一|四分之一/gu;

const FC_RELATIVE_TIME_RE =
  /(?:刚刚|刚才|今天|今日|昨天|昨日|昨晚|前天|本周|这周|上周|本月|上月|今年|去年|明年|最新|20\d{2}\s*年(?:\s*\d{1,2}\s*月)?|\d{1,2}\s*月\s*\d{1,2}\s*日)/gu;

const FC_SUPERLATIVE_RE =
  /(?:全球第一|世界第一|行业第一|全网第一|国内第一|排名第一|登顶|榜首|史上首次|全球首个|行业首个|首次|史无前例|唯一|百分百|百分之百|100%|绝对准确|全面取消|彻底|最快|最强|最便宜|最低价|最高|首个)/gu;

const SUPERLATIVE_CORPUS_HINTS: Array<[RegExp, RegExp]> = [
  [/全球第一|世界第一|行业第一|全网第一|国内第一|排名第一|登顶|榜首/u, /第一|榜首|登顶|#1|no\.?\s*1|rank(?:ed)?\s*(?:#?1|first)|top(?:\s+of)?|leader/i],
  [/首次|史上首次|全球首个|行业首个|首个/u, /首次|首个|first(?:\s+ever)?|inaugural|debut/i],
  [/唯一/u, /唯一|\bonly\b|sole/i],
  [/百分百|百分之百|100%|绝对准确/u, /100%|百分百|百分之百|绝对准确|perfect|absolute/i],
  [/最快|最强|最便宜|最低价|最高/u, /最快|最强|最便宜|最低|最高|fastest|strongest|cheapest|lowest|highest|record/i],
  [/全面取消|彻底/u, /全面|彻底|取消|demonetiz|ban|end|stop|eliminate|cut/i],
];

function buildFlexibleSourceCorpus(item: FactCheckSourceItem): string {
  if ("badNews" in item) return buildCandidateCorpus(item);
  return [
    item.title ?? "",
    item.originalTitle ?? "",
    item.body ?? "",
    item.summary ?? "",
    item.comment ?? "",
    item.followUpNote ?? "",
    ...(item.related ?? []),
    item.sourceName ?? "",
    item.excerpt ?? "",
    item.storyDigest ?? "",
    item.factSummary ?? "",
    item.evidenceQuote ?? "",
  ].filter(Boolean).join("\n");
}

function normalizeSourceMap(
  sourceItems?: ReadonlyMap<string, FactCheckSourceItem> | readonly FactCheckSourceItem[],
): Map<string, string> {
  const byKey = new Map<string, string>();
  if (!sourceItems) return byKey;
  if (sourceItems instanceof Map || (typeof (sourceItems as ReadonlyMap<string, FactCheckSourceItem>).entries === "function" && !Array.isArray(sourceItems))) {
    for (const [k, item] of (sourceItems as ReadonlyMap<string, FactCheckSourceItem>).entries()) {
      byKey.set(k, buildFlexibleSourceCorpus(item));
    }
    return byKey;
  }
  for (let i = 0; i < (sourceItems as readonly FactCheckSourceItem[]).length; i++) {
    const item = (sourceItems as readonly FactCheckSourceItem[])[i]!;
    const key = ("key" in item && item.key) || ("entryKey" in item && item.entryKey) || `item-${i + 1}`;
    byKey.set(key, buildFlexibleSourceCorpus(item));
  }
  return byKey;
}

function snippetAround(text: string, index: number, len: number): string {
  const start = Math.max(0, index - 14);
  const end = Math.min(text.length, index + len + 18);
  const pre = start > 0 ? "…" : "";
  const post = end < text.length ? "…" : "";
  return `${pre}${text.slice(start, end).replace(/\s+/g, " ").trim()}${post}`;
}

// Match complete tokens, preserving decimals, units and version boundaries (4.39% ≠ 14.39%).
function isTokenInCorpus(raw: string, corpus: string, pattern: RegExp): boolean {
  const normalize = (value: string) => value.trim() === "一半" ? "50%" : value.toLowerCase().replace(/\s+/g, "");
  const token = normalize(raw);
  for (const match of corpus.matchAll(pattern)) {
    const candidate = normalize(match[0]);
    if (candidate === token) return true;
    if (pattern === FC_NUMBER_RE && /^\d+%$/.test(token) && /^\d+\.\d+%$/.test(candidate)
        && Math.round(parseFloat(candidate)) === parseFloat(token)) return true;
    if (pattern === FC_CURRENCY_RE) {
      const usd = /^(?:us\$|usd|\$)|美[元金]$/;
      if (!usd.test(token) || !usd.test(candidate)) continue;
      const amount = (value: string) => extractQuantities(value.replace(usd, ""))[0]?.value;
      if (amount(token) !== undefined && amount(token) === amount(candidate)) return true;
    }
  }
  return false;
}

const CLAIM_PRIORITY: Record<FactCheckStatus, number> = {
  needs_review: 0,
  check_time: 1,
  verified: 2,
};

function factCheckTargets(storyboard: WechatVideoStoryboard) {
  const targets: Array<{ beatId: string; field: string; entryKey: string | null; section: BeatSection | "cover" | "publishing"; text: string }> = [];
  if (storyboard.cover.headline.trim()) {
    targets.push({ beatId: "cover", field: "cover.headline", entryKey: storyboard.cover.entryKey, section: "cover", text: storyboard.cover.headline });
  }
  for (const b of storyboard.beats) {
    if (b.narrationDisplay.trim()) {
      targets.push({ beatId: b.id, field: "narrationDisplay", entryKey: b.entryKey, section: b.section, text: b.narrationDisplay });
    }
    if (b.headline.trim()) {
      targets.push({ beatId: b.id, field: "headline", entryKey: b.entryKey, section: b.section, text: b.headline });
    }
    if (b.sourceEvidence?.highlightExcerpt?.trim()) {
      targets.push({ beatId: b.id, field: "sourceEvidence.highlightExcerpt", entryKey: b.entryKey, section: b.section, text: b.sourceEvidence.highlightExcerpt });
    }
    if (b.metric) {
      const mText = `${b.metric.value}${b.metric.unit ?? ""} ${b.metric.label}`.trim();
      if (mText) targets.push({ beatId: b.id, field: "metric", entryKey: b.entryKey, section: b.section, text: mText });
    }
    if (b.comparison) {
      const cText = `${b.comparison.beforeText} ${b.comparison.afterText}`.trim();
      if (cText) targets.push({ beatId: b.id, field: "comparison", entryKey: b.entryKey, section: b.section, text: cText });
    }
    if (b.steps?.length) {
      targets.push({ beatId: b.id, field: "steps", entryKey: b.entryKey, section: b.section, text: b.steps.map((st) => `${st.label} ${st.note ?? ""}`.trim()).join("。") });
    }
  }
  if (storyboard.publishing.caption.trim()) {
    targets.push({ beatId: "publishing", field: "publishing.caption", entryKey: null, section: "publishing", text: storyboard.publishing.caption });
  }

  if (storyboard.publishing.pinnedComment.trim()) {
    targets.push({ beatId: "pinned", field: "publishing.pinnedComment", entryKey: null, section: "publishing", text: storyboard.publishing.pinnedComment });
  }
  return targets;
}

// An editor can change the exported JSON after the full-evidence check but before rendering.
export function matchesCheckedCopy(storyboard: WechatVideoStoryboard, report: FactCheckReport): boolean {
  return report.copyHash === sha256(stableJson(factCheckTargets(storyboard)));
}

/**
 * Extracts every concrete number, currency/valuation, model/version identifier, relative/date time claim,
 * and superlative/ranking claim across the storyboard and cross-checks them against source evidence
 * for a 5-second pre-publish red-flag review.
 */
export function extractFactCheckClaims(
  storyboard: WechatVideoStoryboard,
  sourceItems?: ReadonlyMap<string, FactCheckSourceItem> | readonly FactCheckSourceItem[],
): FactCheckReport {
  const corpusByKey = normalizeSourceMap(sourceItems);
  const hasSources = corpusByKey.size > 0;
  const fullCorpus = [...corpusByKey.values()].join("\n\n");

  const targets = factCheckTargets(storyboard);
  const claims: FactCheckClaim[] = [];
  const seen = new Set<string>();

  const pushClaim = (
    beatId: string,
    field: string,
    category: FactCheckCategory,
    raw: string,
    status: FactCheckStatus,
    context: string,
    note: string,
  ) => {
    const clean = raw.trim();
    if (!clean) return;
    const normKey = `${beatId}|${category}|${clean.toLowerCase().replace(/\s+/g, "")}`;
    if (seen.has(normKey)) return;
    // Avoid duplicating identical caption claims already tracked on a beat
    if (beatId === "publishing" && claims.some((c) => c.category === category && c.claim.toLowerCase().replace(/\s+/g, "") === clean.toLowerCase().replace(/\s+/g, ""))) {
      return;
    }
    seen.add(normKey);
    claims.push({
      id: `fc-${claims.length + 1}`,
      beatId,
      field,
      category,
      claim: clean,
      status,
      context,
      note,
    });
  };

  for (const t of targets) {
    // Same split as the audit: the conclusion may draw on every item of the episode.
    const ownItem = t.section !== "answer" && t.section !== "caveat" && t.section !== "takeaway";
    const corpus = t.entryKey && ownItem ? corpusByKey.get(t.entryKey) ?? "" : fullCorpus;
    const corpusLower = corpus.toLowerCase();
    const usedRanges: Array<[number, number]> = [];
    const overlaps = (start: number, end: number) => usedRanges.some(([s, e]) => start < e && end > s);

    // 1. Currency / Valuation
    for (const m of t.text.matchAll(FC_CURRENCY_RE)) {
      const idx = m.index ?? 0;
      const val = m[0];
      usedRanges.push([idx, idx + val.length]);
      const grounded = hasSources && isTokenInCorpus(val, corpus, FC_CURRENCY_RE);
      pushClaim(
        t.beatId,
        t.field,
        "currency",
        val,
        grounded ? "verified" : "needs_review",
        snippetAround(t.text, idx, val.length),
        grounded ? "金额/估值与来源一致" : hasSources ? "金额/估值未在来源证据中找到对应值，请核实" : "未提供来源语料，请核实金额/估值",
      );
    }

    // 2. Superlatives & absolute ranking claims (before generic numbers so 100% is tagged clearly)
    for (const m of t.text.matchAll(FC_SUPERLATIVE_RE)) {
      const idx = m.index ?? 0;
      const val = m[0];
      const end = idx + val.length;
      if (overlaps(idx, end)) continue;
      usedRanges.push([idx, end]);
      let grounded = false;
      if (hasSources) {
        if (corpusLower.includes(val.toLowerCase())) {
          grounded = true;
        } else {
          for (const [zhRe, enRe] of SUPERLATIVE_CORPUS_HINTS) {
            if (zhRe.test(val) && enRe.test(corpus)) {
              grounded = true;
              break;
            }
          }
        }
      }
      pushClaim(
        t.beatId,
        t.field,
        "superlative",
        val,
        grounded ? "verified" : "needs_review",
        snippetAround(t.text, idx, val.length),
        grounded ? "绝对/排名措辞有来源支撑，发布前确认边界" : hasSources ? "绝对/排名表述未在来源中直接证实，发布前 5 秒复核" : "未提供来源语料，请复核绝对/排名表述",
      );
    }

    // 3. Relative & explicit time claims
    for (const m of t.text.matchAll(FC_RELATIVE_TIME_RE)) {
      const idx = m.index ?? 0;
      const val = m[0];
      const end = idx + val.length;
      if (overlaps(idx, end)) continue;
      usedRanges.push([idx, end]);
      const isExplicitDate = /20\d{2}|\d{1,2}\s*月/.test(val);
      let status: FactCheckStatus = "check_time";
      let note = "相对时间表达，发布前确认时效是否仍然准确";
      if (isExplicitDate) {
        const grounded = !hasSources || isTokenInCorpus(val, corpus, FC_RELATIVE_TIME_RE);
        status = grounded ? "check_time" : "needs_review";
        note = grounded ? "明确日期/年份，发布前快速确认时效" : "日期/年份在来源中未直接出现，请核对";
      }
      pushClaim(t.beatId, t.field, "time", val, status, snippetAround(t.text, idx, val.length), note);
    }

    // 4. Model / chip / software version identifiers
    for (const m of t.text.matchAll(FC_VERSION_RE)) {
      const idx = m.index ?? 0;
      const val = m[0].trim();
      const end = idx + m[0].length;
      if (overlaps(idx, end)) continue;
      // Skip bare non-version words without any digit
      if (!/\d/.test(val)) continue;
      if (/^20\d{2}$/.test(val)) continue;
      if (/^\d+(?:\.\d+)?(?:GB|TB|MB|KB|ms|fps|Hz|kHz|K)$/i.test(val)) continue;
      usedRanges.push([idx, end]);
      const grounded = hasSources && isTokenInCorpus(val, corpus, FC_VERSION_RE);
      pushClaim(
        t.beatId,
        t.field,
        "version",
        val,
        grounded ? "verified" : "needs_review",
        snippetAround(t.text, idx, m[0].length),
        grounded ? "模型/型号版本号与来源一致" : hasSources ? "模型/型号版本号未在来源中找到，请核对拼写与版本" : "未提供来源语料，请核对模型/版本号",
      );
    }

    // 5. General numbers, percentages, hardware capacities, multipliers
    for (const m of t.text.matchAll(FC_NUMBER_RE)) {
      const idx = m.index ?? 0;
      const val = m[0].trim();
      const end = idx + m[0].length;
      if (overlaps(idx, end)) continue;
      // Ignore small single-digit ordinals without unit like "1" or "2" unless percentage/unit/scale present
      const pureDigit = /^\d+$/.test(val);
      if (pureDigit && Number(val) < 10) continue;
      // Ignore episode numbers like 第 77 期 or date fragments like 2026-12-09
      const around = t.text.slice(Math.max(0, idx - 3), Math.min(t.text.length, end + 3));
      if (/第\s*\d+\s*期|\d{4}-\d{2}-\d{2}|#\d+/.test(around)) continue;
      if (/^\d+K$/i.test(val) && /壁纸/.test(t.text.slice(end, end + 6))) continue;
      usedRanges.push([idx, end]);
      const grounded = hasSources && isTokenInCorpus(val, corpus, FC_NUMBER_RE);
      pushClaim(
        t.beatId,
        t.field,
        "number",
        val,
        grounded ? "verified" : "needs_review",
        snippetAround(t.text, idx, m[0].length),
        grounded ? "关键数字/指标与来源一致" : hasSources ? "数字/指标未在来源中找到依据，请核对" : "未提供来源语料，请核对数字",
      );
    }
  }

  claims.sort((a, b) => CLAIM_PRIORITY[a.status] - CLAIM_PRIORITY[b.status]);

  const verifiedCount = claims.filter((c) => c.status === "verified").length;
  const checkTimeCount = claims.filter((c) => c.status === "check_time").length;
  const needsReviewCount = claims.filter((c) => c.status === "needs_review").length;

  return {
    copyHash: sha256(stableJson(targets)),
    totalClaims: claims.length,
    verifiedCount,
    checkTimeCount,
    needsReviewCount,
    hasRedFlags: needsReviewCount > 0,
    claims,
  };
}

const FACT_CHECK_BADGE: Record<FactCheckStatus, string> = {
  needs_review: "🔴 待复核",
  check_time: "🟡 核对时效",
  verified: "🟢 来源有匹配",
};

const FACT_CHECK_CATEGORY_LABEL: Record<FactCheckCategory, string> = {
  currency: "金额/估值",
  number: "数字/指标",
  version: "模型/版本",
  time: "时间/时效",
  superlative: "绝对/排名",
};

export function formatFactCheckMarkdown(report: FactCheckReport): string {
  const lines: string[] = [
    `- 总计提取声明 **${report.totalClaims}** 条：🔴 待复核 **${report.needsReviewCount}** ｜ 🟡 核对时效 **${report.checkTimeCount}** ｜ 🟢 来源有匹配 **${report.verifiedCount}**`,
  ];
  if (report.claims.length === 0) {
    lines.push("- 未检测到高风险数字、版本、时间或排名声明。");
    return lines.join("\n");
  }
  lines.push("");
  lines.push("| 状态 | 类型 | 声明 | 位置 | 上下文 / 备注 |");
  lines.push("| --- | --- | --- | --- | --- |");
  for (const c of report.claims) {
    const safeCtx = c.context.replace(/\|/g, "｜");
    const safeNote = c.note.replace(/\|/g, "｜");
    const safeClaim = c.claim.replace(/\|/g, "｜");
    lines.push(`| ${FACT_CHECK_BADGE[c.status]} | ${FACT_CHECK_CATEGORY_LABEL[c.category]} | \`${safeClaim}\` | ${c.beatId} | ${safeCtx}（${safeNote}） |`);
  }
  return lines.join("\n");
}

// ── One-Fish-Many-Eats Multi-Platform Publishing Pack ─────────────────────────

export interface PublishPackBeatTiming {
  beatId: string;
  start: number;
  end: number;
}

export interface BuildPublishPackOptions {
  date: string;
  issueNumber: number;
  site?: string;
  siteUrl?: string;
  beatTimings?: readonly PublishPackBeatTiming[];
  stories?: readonly StoryRefAsset[];
  sourceItems?: ReadonlyMap<string, FactCheckSourceItem> | readonly FactCheckSourceItem[];
  factCheck?: FactCheckReport;
}

function clipClean(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(clean);
  if (chars.length <= maxChars) return clean;
  return chars.slice(0, maxChars).join("").replace(/[，。、：；！？,.;:·|\-—\s]+$/u, "").trim();
}

function formatMmSs(totalSeconds: number): string {
  const sec = Math.max(0, Math.round(totalSeconds));
  const mm = Math.floor(sec / 60);
  const ss = sec % 60;
  return `${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

function buildChapters(
  storyboard: WechatVideoStoryboard,
  beatTimings?: readonly PublishPackBeatTiming[],
): { chapters: ChapterTimestamp[]; totalDurationSec: number } {
  const timingById = new Map((beatTimings ?? []).map((t) => [t.beatId, t]));
  let cursor = 0;
  const resolved: Array<{ beat: StoryboardBeat; start: number; end: number }> = [];

  for (const b of storyboard.beats) {
    const exact = timingById.get(b.id);
    if (exact) {
      resolved.push({ beat: b, start: Math.max(0, exact.start), end: Math.max(exact.start, exact.end) });
      cursor = Math.max(cursor, exact.end);
    } else {
      const dur = charLen(b.narrationDisplay) / WECHAT_VIDEO_LIMITS.spokenCharsPerSecond
        + (b.delivery.pauseBeforeMs + b.delivery.pauseAfterMs) / 1000;
      const start = cursor;
      const end = cursor + Math.max(1.5, dur);
      resolved.push({ beat: b, start, end });
      cursor = end;
    }
  }

  // One chapter per step of the argument; belief and caveat ride with their neighbours.
  const CHAPTER_PREFIX: Partial<Record<BeatSection, string>> = {
    question: "",
    turn: "但是：",
    explain: "原因：",
    answer: "答案：",
    takeaway: "一句话：",
  };
  const chapters: ChapterTimestamp[] = [];
  const seen = new Set<BeatSection>();
  for (const { beat, start } of resolved) {
    const prefix = CHAPTER_PREFIX[beat.section];
    if (prefix === undefined || seen.has(beat.section)) continue;
    seen.add(beat.section);
    const text = beat.section === "question" ? storyboard.question
      : beat.section === "answer" ? storyboard.answer
      : beat.section === "takeaway" ? storyboard.takeaway
      : beat.headline
        || (beat.metric ? `${beat.metric.label} ${beat.metric.value}${beat.metric.unit ?? ""}` : "")
        || (beat.comparison ? `${beat.comparison.beforeText}，${beat.comparison.afterText}` : "")
        || beat.narrationDisplay;
    chapters.push({
      time: formatMmSs(start),
      seconds: Math.round(start),
      beatId: beat.id,
      section: beat.section,
      title: `${prefix}${clipClean(text, 24)}`,
    });
  }

  // Guarantee first chapter starts at 00:00 for YouTube/Bilibili chapter parsers
  if (chapters.length > 0 && chapters[0]!.seconds !== 0) {
    chapters[0] = { ...chapters[0]!, seconds: 0, time: "00:00" };
  }

  return { chapters, totalDurationSec: Math.round(cursor) };
}

function normalizeTagList(tags: readonly string[], extra: readonly string[], limit: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...tags, ...extra]) {
    const clean = "#" + raw.trim().replace(/^#+/, "").replace(/\s+/g, "");
    if (clean.length <= 1) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Generates a ready-to-publish multi-platform copy pack (视频号 / X / 小红书 / B站 / YouTube / 抖音)
 * with exact/estimated chapter timestamps and an embedded 5-second fact-check checklist.
 */
export function buildPlatformPublishPack(
  storyboard: WechatVideoStoryboard,
  options: BuildPublishPackOptions,
): PlatformPublishPack {
  const rawSiteUrl = (options.siteUrl || (options.site ? `https://${options.site.replace(/^https?:\/\//, "")}` : SITE.defaultUrl)).replace(/\/+$/, "");
  const siteHost = options.site?.replace(/^https?:\/\//, "").replace(/\/+$/, "") || new URL(rawSiteUrl).host;
  const dailyUrl = `${rawSiteUrl}/daily/${options.date}`;
  const { chapters, totalDurationSec } = buildChapters(storyboard, options.beatTimings);
  const chaptersText = chapters.map((c) => `${c.time} ${c.title}`).join("\n");

  const factCheck = options.factCheck ?? extractFactCheckClaims(
    storyboard,
    options.sourceItems ?? options.stories?.map((s) => ({ key: s.key, title: s.title, sourceName: s.sourceName })),
  );

  const question = storyboard.question.trim() || storyboard.cover.headline.trim();
  const answer = storyboard.answer.trim();
  const takeaway = storyboard.takeaway.trim();
  const debate = storyboard.publishing.debateQuestion.trim();
  const seriesTag = `#${WECHAT_VIDEO_SERIES.replace(/\s+/g, "")}`;
  const baseHashtags = normalizeTagList(storyboard.publishing.hashtags, [seriesTag, "#人工智能"], 7);
  const plainTags = baseHashtags.map((t) => t.replace(/^#+/, ""));
  const explainLines = storyboard.beats
    .filter((b) => b.section === "turn" || b.section === "explain")
    .map((b) => clipClean(b.narrationDisplay, 60));
  const caveat = storyboard.beats.find((b) => b.section === "caveat")?.narrationDisplay.trim() ?? "";
  const sourceLine = `新闻原文和出处：${dailyUrl}`;

  // 1. 视频号 (WeChat Channels): the caption opens on the question, like the cover and the first frame.
  const wechatShortTitle = sanitizeWechatShortTitle(storyboard.cover.headline || question, options.date);
  const wechatCaption = storyboard.publishing.caption.trim()
    || [question, "", baseHashtags.join(" ")].join("\n");
  const wechatPinned = storyboard.publishing.pinnedComment.trim()
    || `${debate ? `${debate} ` : ""}这条新闻的原文和出处在 ${siteHost}，也可以微信搜一搜公众号「${SITE.name}」。`;

  // 2. X / Twitter
  const xHashtags = normalizeTagList(["#AI", ...baseHashtags.filter((t) => t !== "#人工智能")], [], 3);
  const xTweet = [question, "", answer, "", sourceLine, xHashtags.join(" ")].join("\n");
  const xThread: string[] = [`1/ ${question}`];
  if (explainLines.length > 0) xThread.push(`2/ ${explainLines.join(" ")}`);
  xThread.push(`${xThread.length + 1}/ ${answer}${caveat ? `\n\n${caveat}` : ""}`);
  xThread.push(`${xThread.length + 1}/ ${takeaway}\n\n${sourceLine} ${xHashtags.join(" ")}`);

  // 3. 小红书 (Xiaohongshu)
  const xhsTitle = clipClean(question, 20);
  const xhsHashtags = normalizeTagList(baseHashtags, ["#AI科普", "#科技前沿"], 7);
  const xhsBody = [
    question,
    "",
    ...explainLines,
    "",
    answer,
    ...(caveat ? [caveat] : []),
    "",
    takeaway,
    ...(debate ? ["", debate] : []),
    `原文和出处搜「${SITE.name}」或访问 ${siteHost}`,
    "",
    xhsHashtags.join(" "),
  ].join("\n");

  // 4. B站 (Bilibili)
  const biliTitle = clipClean(question, 80);
  const biliDesc = [
    takeaway,
    "",
    "章节时间轴：",
    chaptersText,
    "",
    ...(debate ? [debate] : []),
    sourceLine,
  ].join("\n");
  const biliTags = [...new Set([...plainTags, "人工智能", "科普", "AI"])].slice(0, 10);

  // 5. YouTube / Shorts
  const ytTitle = clipClean(`${question} | ${SITE.name}`, 100);
  const ytTags = [...new Set(["AI", "AI explained", "Artificial Intelligence", ...plainTags])].slice(0, 12);
  const ytDesc = [
    `${question} ${answer}`,
    "",
    "Chapters:",
    chaptersText,
    "",
    `Source and original reporting: ${dailyUrl}`,
    "",
    normalizeTagList(["#AI", ...baseHashtags], [], 3).join(" "),
  ].join("\n");

  // 6. 抖音 (Douyin)
  const douyinHashtags = normalizeTagList(baseHashtags, ["#科技"], 5);
  const douyinCaption = [`${question} ${takeaway}`, douyinHashtags.join(" ")].join("\n");

  return {
    date: options.date,
    issueNumber: options.issueNumber,
    siteUrl: rawSiteUrl,
    dailyUrl,
    estimatedDurationSec: totalDurationSec || storyboard.meta.qualityReport.estimatedDurationSec,
    chapters,
    factCheck,
    platforms: {
      wechatChannels: {
        shortTitle: wechatShortTitle,
        caption: wechatCaption,
        pinnedComment: wechatPinned,
        hashtags: baseHashtags,
      },
      x: {
        tweet: xTweet,
        thread: xThread,
        hashtags: xHashtags,
      },
      xiaohongshu: {
        title: xhsTitle,
        body: xhsBody,
        hashtags: xhsHashtags,
      },
      bilibili: {
        title: biliTitle,
        description: biliDesc,
        tags: biliTags,
        chaptersText,
      },
      youtube: {
        title: ytTitle,
        description: ytDesc,
        tags: ytTags,
        chaptersText,
      },
      douyin: {
        caption: douyinCaption,
        hashtags: douyinHashtags,
      },
    },
  };
}

export function formatPublishPackMarkdown(pack: PlatformPublishPack): string {
  const { platforms } = pack;
  return [
    `# ${SITE.name}「${WECHAT_VIDEO_SERIES}」#${pack.issueNumber} 多平台发布包（${pack.date}）`,
    "",
    `- 预估时长：**${pack.estimatedDurationSec}s**`,
    `- 新闻原文和出处：${pack.dailyUrl}`,
    `- 事实核查状态：${pack.factCheck.hasRedFlags ? `⚠️ 有 ${pack.factCheck.needsReviewCount} 项待复核` : "✅ 无红旗项"}（共 ${pack.factCheck.totalClaims} 条声明，🟡 时效核对 ${pack.factCheck.checkTimeCount} 条）`,
    "",
    "## ⏱️ 5 秒事实核查红旗清单（发布前先扫一眼）",
    "",
    formatFactCheckMarkdown(pack.factCheck),
    "",
    "## 📍 章节时间轴（B站 / YouTube 通用）",
    "",
    "```text",
    platforms.bilibili.chaptersText,
    "```",
    "",
    "## 1. 视频号（WeChat Channels）",
    "",
    `**短标题（≤16字）**：\`${platforms.wechatChannels.shortTitle}\``,
    "",
    "**正文描述**：",
    "```text",
    platforms.wechatChannels.caption,
    "```",
    "",
    "**置顶评论**：",
    "```text",
    platforms.wechatChannels.pinnedComment,
    "```",
    "",
    "## 2. X / Twitter",
    "",
    "**单条快发**：",
    "```text",
    platforms.x.tweet,
    "```",
    "",
    "**展开串推（Thread）**：",
    ...platforms.x.thread.flatMap((post, idx) => [`**Post ${idx + 1}**`, "```text", post, "```"]),
    "",
    "## 3. 小红书（Xiaohongshu）",
    "",
    `**标题（≤20字）**：\`${platforms.xiaohongshu.title}\``,
    "",
    "**正文**：",
    "```text",
    platforms.xiaohongshu.body,
    "```",
    "",
    "## 4. B站（Bilibili）",
    "",
    `**标题**：\`${platforms.bilibili.title}\``,
    "",
    `**标签**：${platforms.bilibili.tags.join(" / ")}`,
    "",
    "**简介（含章节时间轴）**：",
    "```text",
    platforms.bilibili.description,
    "```",
    "",
    "## 5. YouTube / Shorts",
    "",
    `**Title**：\`${platforms.youtube.title}\``,
    "",
    `**Tags**：${platforms.youtube.tags.join(", ")}`,
    "",
    "**Description**：",
    "```text",
    platforms.youtube.description,
    "```",
    "",
    "## 6. 抖音（Douyin）",
    "",
    "```text",
    platforms.douyin.caption,
    "```",
    "",
  ].join("\n");
}
