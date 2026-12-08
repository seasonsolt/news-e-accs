// Fact-grounding auditor, deterministic TTS pronunciation normalizer and 0-100 quality gate for the
// 视频号 v2 Director's Storyboard. Fixes the 7 failure modes of legacy compose.ts `grounded()` when used
// on spoken Chinese video scripts, and eliminates silent raw-title fallback degradation.
import {
  WECHAT_VIDEO_LIMITS,
  type PronunciationHint,
  type QualityReport,
  type StoryboardBeat,
  type WechatVideoStoryboard,
} from "@aihot/contracts/wechat-video";
import { ENTITIES, IDENTITY_LEXICON, PLAIN_TERMS } from "@aihot/industry/taxonomy";
import { SITE } from "@aihot/site";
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
  | "safety_mismatch"
  | "keyword_mismatch"
  | "title_echo"
  | "length_budget"
  | "gpu_budget"
  | "missing_payload"
  | "cliche_warning"
  | "visual_variety";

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
const STALE_OPENER_RE = /^(?:各位)?(?:早上好|上午好|中午好|晚上好|大家好|欢迎收看|欢迎来到|这里是[^，。]{0,12}早报)/u;
const ANALYST_CLICHE_RE = /值得关注|引发热议|意义重大|才是看点|迈出重要一步|开启新篇章|氛围编程/u;
const ART_PROMPT_TEXT_RE = /\b(?:headline|title text|caption text|with text saying|readable text|typography overlay)\b/i;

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
  const cleaned = text.replace(/(\d),(?=\d{3}\b)/g, "$1");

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

function quantityGrounded(q: ParsedQuantity, corpusQuantities: ParsedQuantity[], knownLower: string): boolean {
  if (knownLower.includes(q.raw.toLowerCase().replace(/\s+/g, "")) || knownLower.includes(q.raw.toLowerCase())) return true;
  // Also match raw digits stripped of scale suffix if plain number appears
  for (const cq of corpusQuantities) {
    if (q.isPercent !== cq.isPercent) continue;
    if (cq.value === 0 && q.value === 0) return true;
    const rel = Math.abs(q.value - cq.value) / Math.max(Math.abs(cq.value), 1e-9);
    if (rel <= 0.015) return true;
  }
  return false;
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
    if (!quantityGrounded(q, corpusQuantities, knownLower)) {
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

/** Bigram Dice similarity over CJK + alphanumeric characters, used to detect lazy rapid-hit title echoing. */
export function textSimilarity(a: string, b: string): number {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{Script=Han}a-z0-9]+/gu, "");
  const sa = norm(a);
  const sb = norm(b);
  if (!sa || !sb) return 0;
  if (sa === sb) return 1;
  if (sa.length < 2 || sb.length < 2) return sa === sb ? 1 : 0;
  const bigrams = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) {
      const g = s.slice(i, i + 2);
      m.set(g, (m.get(g) ?? 0) + 1);
    }
    return m;
  };
  const ma = bigrams(sa);
  const mb = bigrams(sb);
  let overlap = 0;
  for (const [g, ca] of ma) overlap += Math.min(ca, mb.get(g) ?? 0);
  return (2 * overlap) / (sa.length - 1 + sb.length - 1);
}

const charLen = (s: string) => Array.from(s.trim()).length;

/**
 * Runs the complete zero-LLM editorial quality & fact-grounding gate over a v2 storyboard.
 */
export function auditStoryboard(
  storyboard: WechatVideoStoryboard,
  candidates: ReadonlyMap<string, EvidenceCandidate>,
  episodeMeta: { date: string; issueNumber: number; site: string },
): AuditResult {
  const violations: AuditViolation[] = [];
  const [, month, day] = episodeMeta.date.split("-").map(Number);
  const episodeHeader = `${episodeMeta.date} ${month}月${day}日 ${month}.${day} 第${episodeMeta.issueNumber}期 ${episodeMeta.site} ${SITE.name} AI早报 e/acc`;
  const episodeCorpus = [episodeHeader, ...[...candidates.values()].map(buildCandidateCorpus)].join("\n\n");

  const corpusForBeat = (beat: StoryboardBeat): string => {
    if (beat.section === "hook" || beat.section === "co_lead" || beat.section === "closing") return episodeCorpus;
    const cand = beat.entryKey ? candidates.get(beat.entryKey) : undefined;
    return cand ? `${episodeHeader}\n${buildCandidateCorpus(cand)}` : episodeCorpus;
  };

  // ── Cover checks ──
  const coverCand = storyboard.cover.entryKey ? candidates.get(storyboard.cover.entryKey) : undefined;
  const coverCorpus = coverCand ? `${episodeHeader}\n${buildCandidateCorpus(coverCand)}\n${episodeCorpus}` : episodeCorpus;
  violations.push(...auditTextGrounding(storyboard.cover.hookHeadline, coverCorpus, "cover", "cover.hookHeadline"));
  if (BANNED_HYPE_RE.test(storyboard.cover.hookHeadline)) {
    violations.push({ beatId: "cover", field: "cover.hookHeadline", kind: "banned_hype", hard: true, detail: "封面标题含感叹号或禁用营销词" });
  }
  if (charLen(storyboard.cover.hookHeadline) > WECHAT_VIDEO_LIMITS.coverHeadlineMax) {
    violations.push({ beatId: "cover", field: "cover.hookHeadline", kind: "length_budget", hard: true, detail: `封面标题超过 ${WECHAT_VIDEO_LIMITS.coverHeadlineMax} 字` });
  }
  if (storyboard.cover.highlightWord && !storyboard.cover.hookHeadline.includes(storyboard.cover.highlightWord)) {
    violations.push({ beatId: "cover", field: "cover.highlightWord", kind: "keyword_mismatch", hard: true, token: storyboard.cover.highlightWord, detail: "封面高亮词不是封面标题的子串" });
  }

  // ── Beat-by-beat checks ──
  let brollCount = 0;
  let artCount = 0;
  let totalChars = 0;
  let rapidCount = 0;
  let rapidEchoCount = 0;
  let clicheCount = 0;
  let duplicateTemplateCount = 0;

  for (let i = 0; i < storyboard.beats.length; i++) {
    const b = storyboard.beats[i]!;
    const corpus = corpusForBeat(b);
    const cand = b.entryKey ? candidates.get(b.entryKey) : undefined;
    const displayLen = charLen(b.narrationDisplay);
    totalChars += displayLen;

    // Grounding across narration + visible copy + structured payloads
    violations.push(...auditTextGrounding(b.narrationDisplay, corpus, b.id, "narrationDisplay"));
    if (b.headline) violations.push(...auditTextGrounding(b.headline, corpus, b.id, "headline"));
    if (b.metric) {
      violations.push(...auditTextGrounding(`${b.metric.value}${b.metric.unit ?? ""} ${b.metric.label} ${b.metric.delta ?? ""}`, corpus, b.id, "metric"));
    }
    if (b.comparison) {
      violations.push(...auditTextGrounding(`${b.comparison.beforeLabel} ${b.comparison.beforeText} ${b.comparison.afterLabel} ${b.comparison.afterText} ${b.comparison.verdict ?? ""}`, corpus, b.id, "comparison"));
    }
    if (b.quote) {
      violations.push(...auditTextGrounding(`${b.quote.text} ${b.quote.attribution}`, corpus, b.id, "quote"));
    }
    if (b.bullets?.length) {
      for (const bullet of b.bullets) violations.push(...auditTextGrounding(bullet, corpus, b.id, "bullets"));
    }

    // Anti-cringe, opener, and bad-news safety
    if (BANNED_HYPE_RE.test(b.narrationDisplay) || BANNED_HYPE_RE.test(b.headline ?? "")) {
      violations.push({ beatId: b.id, field: "narrationDisplay", kind: "banned_hype", hard: true, detail: "包含感叹号或禁用营销词" });
    }
    if (b.section === "hook" && STALE_OPENER_RE.test(b.narrationDisplay.trim())) {
      violations.push({ beatId: b.id, field: "narrationDisplay", kind: "stale_opener", hard: true, detail: "开场使用了禁用的“早上好/这里是AI早报”寒暄套话" });
    }
    if (ANALYST_CLICHE_RE.test(b.narrationDisplay)) {
      clicheCount++;
      violations.push({ beatId: b.id, field: "narrationDisplay", kind: "cliche_warning", hard: false, detail: "口播含分析师套话或生硬机翻词" });
    }
    if (cand?.badNews && (b.section === "egg" || b.type === "egg_punchline" || b.delivery.emotion === "deadpan_wry")) {
      violations.push({ beatId: b.id, field: "delivery.emotion", kind: "safety_mismatch", hard: true, detail: "坏消息/事故/诉讼/裁员条目禁止放进彩蛋或使用调侃语气" });
    }

    // Length & pacing budgets
    if (displayLen > WECHAT_VIDEO_LIMITS.narrationMax) {
      violations.push({ beatId: b.id, field: "narrationDisplay", kind: "length_budget", hard: true, detail: `单段口播超过 ${WECHAT_VIDEO_LIMITS.narrationMax} 字` });
    }
    if (b.section === "hook" && displayLen > 45) {
      violations.push({ beatId: b.id, field: "narrationDisplay", kind: "length_budget", hard: true, detail: `开场钩子超过 45 字（当前 ${displayLen} 字），前 3 秒太拖沓` });
    }

    // Rapid-hit title echo check
    if (b.section === "rapid" && cand) {
      rapidCount++;
      const sim = textSimilarity(b.narrationDisplay, cand.title);
      if (sim >= 0.78 && displayLen <= charLen(cand.title) + 12) {
        rapidEchoCount++;
        violations.push({ beatId: b.id, field: "narrationDisplay", kind: "title_echo", hard: true, detail: `快讯复述原标题（相似度 ${Math.round(sim * 100)}%），缺少人话洞察` });
      }
    }

    // Highlight keyword alignment
    for (const kw of b.highlightKeywords) {
      if (!b.narrationDisplay.includes(kw)) {
        violations.push({ beatId: b.id, field: "highlightKeywords", kind: "keyword_mismatch", hard: true, token: kw, detail: `高亮词「${kw}」不在 narrationDisplay 中` });
      }
    }

    // Visual template variety & GPU budget
    const prev = i > 0 ? storyboard.beats[i - 1] : undefined;
    if (prev && prev.type === b.type && b.type !== "rapid_card") {
      duplicateTemplateCount++;
      violations.push({ beatId: b.id, field: "type", kind: "visual_variety", hard: false, detail: `相邻两拍重复使用视觉模板 ${b.type}` });
    }
    if (b.visualIntent.kind === "broll_video") brollCount++;
    if (b.visualIntent.kind === "editorial_art") artCount++;
    if (b.visualIntent.prompt && ART_PROMPT_TEXT_RE.test(b.visualIntent.prompt)) {
      violations.push({ beatId: b.id, field: "visualIntent.prompt", kind: "cliche_warning", hard: false, detail: "AI 画面提示词疑似要求渲染文字" });
    }

    // Zero-image resilience payload verification
    if (b.type === "closing_cta" && !b.cta?.question?.trim()) {
      violations.push({ beatId: b.id, field: "cta.question", kind: "missing_payload", hard: true, detail: "结尾 CTA 缺少具体互动辩论问题" });
    }
    if (b.visualIntent.kind === "procedural") {
      const hasPayload = Boolean(b.metric || b.comparison || b.quote || b.bullets?.length || b.entities?.length || b.sourceEvidence || b.cta || b.headline);
      if (!hasPayload) {
        violations.push({ beatId: b.id, field: "visualIntent", kind: "missing_payload", hard: true, detail: "procedural 画面缺少结构化图形数据，可能导致空白卡片" });
      }
    }
  }

  if (brollCount > WECHAT_VIDEO_LIMITS.brollMax) {
    violations.push({ beatId: "episode", field: "visualIntent.kind", kind: "gpu_budget", hard: true, detail: `broll_video 数量为 ${brollCount}，超出预算上限 ${WECHAT_VIDEO_LIMITS.brollMax}` });
  }
  if (artCount > WECHAT_VIDEO_LIMITS.editorialArtMax - 1) {
    violations.push({ beatId: "episode", field: "visualIntent.kind", kind: "gpu_budget", hard: true, detail: `beat 级 editorial_art 数量为 ${artCount}，超出预算上限 ${WECHAT_VIDEO_LIMITS.editorialArtMax - 1}（另保留 1 张给封面）` });
  }

  // Publishing check
  const closingBeat = storyboard.beats.find((b) => b.section === "closing" || b.type === "closing_cta");
  const hasDebateQuestion = /[?？]/.test(storyboard.publishing.debateQuestion) || /[?？]/.test(closingBeat?.narrationDisplay ?? "");
  if (!hasDebateQuestion) {
    violations.push({ beatId: "publishing", field: "publishing.debateQuestion", kind: "cliche_warning", hard: false, detail: "结尾缺少明确的疑问句互动提问" });
  }

  // ── 0–100 Deterministic Quality Rubric ──
  const deduped = deduplicateViolations(violations);
  const hardViolations = deduped.filter((v) => v.hard);
  const groundingHard = hardViolations.filter((v) => v.kind === "ungrounded_entity" || v.kind === "ungrounded_number" || v.kind === "ungrounded_stat").length;

  const hookBeat = storyboard.beats.find((b) => b.section === "hook") ?? storyboard.beats[0];
  const hookLen = hookBeat ? charLen(hookBeat.narrationDisplay) : 0;
  const hookStale = hardViolations.some((v) => v.kind === "stale_opener");
  const hookStrength = Math.max(0, 20 - (hookStale ? 15 : 0) - (hookLen < 10 || hookLen > 36 ? 5 : 0) - (charLen(storyboard.cover.hookHeadline) > 18 ? 4 : 0));

  const leadBeats = storyboard.beats.filter((b) => b.section === "lead" || b.section === "co_lead").length;
  const insightDensity = Math.max(
    0,
    25
      - rapidEchoCount * 8
      - (leadBeats < 2 ? 7 : 0)
      - (!hasDebateQuestion ? 5 : 0)
      - (rapidCount === 0 && leadBeats < 3 ? 5 : 0),
  );

  const estimatedPauseSec = storyboard.beats.reduce((s, b) => s + (b.delivery.pauseBeforeMs + b.delivery.pauseAfterMs) / 1000, 0);
  const estimatedDurationSec = Math.round(totalChars / WECHAT_VIDEO_LIMITS.spokenCharsPerSecond + estimatedPauseSec);
  const hypeHard = hardViolations.filter((v) => v.kind === "banned_hype").length;
  const durationPenalty = estimatedDurationSec < 45 || estimatedDurationSec > 110 ? 5 : 0;
  const audioNaturalness = Math.max(0, 20 - hypeHard * 8 - clicheCount * 3 - durationPenalty);

  const visualHard = hardViolations.filter((v) => v.kind === "gpu_budget" || v.kind === "missing_payload" || v.kind === "keyword_mismatch").length;
  const visualVariety = Math.max(0, 15 - visualHard * 5 - duplicateTemplateCount * 3);

  const factGrounding = Math.max(0, 20 - groundingHard * 10);
  const overallScore = hookStrength + insightDensity + audioNaturalness + visualVariety + factGrounding;

  return {
    report: {
      overallScore,
      dimensions: { hookStrength, insightDensity, audioNaturalness, visualVariety, factGrounding },
      hardViolations: hardViolations.map((v) => `[${v.beatId}:${v.field}] ${v.detail}`),
      warnings: deduped.filter((v) => !v.hard).map((v) => `[${v.beatId}:${v.field}] ${v.detail}`),
      repairedBeats: [],
      estimatedDurationSec,
    },
    violations: deduped,
    hardViolations,
  };
}

/**
 * Deterministic post-repair safety clamp: enforces GPU budget, keyword substring invariants,
 * no exclamation marks, and bad-news egg safety without ever falling back to raw RSS titles.
 */
export function applyFinalSafetyGuards(
  storyboard: WechatVideoStoryboard,
  candidates: ReadonlyMap<string, EvidenceCandidate>,
): WechatVideoStoryboard {
  const stripBang = (s: string) => s.replace(/[!！]+/g, "。").replace(/。{2,}/g, "。").trim();

  let brollUsed = 0;
  let artUsed = 0;

  const cleanCover = {
    ...storyboard.cover,
    hookHeadline: Array.from(stripBang(storyboard.cover.hookHeadline).replace(/。$/, "")).slice(0, WECHAT_VIDEO_LIMITS.coverHeadlineMax).join(""),
  };
  if (cleanCover.highlightWord && !cleanCover.hookHeadline.includes(cleanCover.highlightWord)) {
    delete cleanCover.highlightWord;
  }

  const beats: StoryboardBeat[] = [];
  for (const raw of storyboard.beats) {
    const cand = raw.entryKey ? candidates.get(raw.entryKey) : undefined;
    // Never allow a bad-news story to survive in the egg slot
    if (cand?.badNews && (raw.section === "egg" || raw.type === "egg_punchline")) continue;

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
    if (visualIntent.kind === "broll_video") {
      if (brollUsed < WECHAT_VIDEO_LIMITS.brollMax && visualIntent.prompt) {
        brollUsed++;
      } else if (artUsed < WECHAT_VIDEO_LIMITS.editorialArtMax - 1 && visualIntent.prompt) {
        artUsed++;
        visualIntent = { kind: "editorial_art", prompt: visualIntent.prompt, fallbackGraphic: visualIntent.fallbackGraphic };
      } else {
        visualIntent = { kind: "procedural", fallbackGraphic: visualIntent.fallbackGraphic };
      }
    } else if (visualIntent.kind === "editorial_art") {
      if (artUsed < WECHAT_VIDEO_LIMITS.editorialArtMax - 1 && visualIntent.prompt) {
        artUsed++;
      } else {
        visualIntent = { kind: "procedural", fallbackGraphic: visualIntent.fallbackGraphic };
      }
    }

    const delivery = cand?.badNews
      ? { ...raw.delivery, emotion: "sober_factual" as const }
      : raw.delivery;

    const headline = raw.headline ? stripBang(raw.headline).replace(/。$/, "") : undefined;
    const beat: StoryboardBeat = {
      ...raw,
      headline: headline || (visualIntent.kind === "procedural" && !raw.metric && !raw.comparison && !raw.quote && !raw.cta ? raw.kicker : undefined),
      narrationDisplay: display,
      narrationSpoken,
      pronunciationHints,
      highlightKeywords,
      delivery,
      visualIntent,
    };
    beats.push(beat);
  }

  return {
    ...storyboard,
    cover: cleanCover,
    beats,
  };
}
