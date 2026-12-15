// Shared v2 contract for the 视频号 (WeChat Channels) 「AI 早报」 daily show: decouples backend editorial
// intelligence (packages/backend/src/newsletter/wechat-video.ts), cloud GPU media synthesis
// (scripts/colab-media-worker.py + scripts/wechat-video.ts), broadcast HyperFrames composition
// (packages/backend/src/newsletter/wechat-video-composition.ts) and the Admin Storyboard Studio.

export type WechatVideoTheme = "amber" | "ink" | "blue";

export const VIDEO_VISUAL_STYLES = ["editorial_plate", "obsidian"] as const;
export type VideoVisualStyle = (typeof VIDEO_VISUAL_STYLES)[number];

/** Plate-derived morning editorial paper palette (WCAG-AA verified against paperBg and skyDark). */
export interface DailyPlatePalette {
  paperBg: string;
  panelBg: string;
  ink: string;
  inkMuted: string;
  accent: string;
  accentSoft: string;
  skyDark: string;
  skyInk: string;
  line: string;
  mood: "warm" | "cool";
}

/** Daily editorial plate artwork (shared with newsletter & daily wallpaper) + derived palette. */
export interface DailyPlateSpec {
  imageUrl?: string;
  title?: string;
  palette: DailyPlatePalette;
}

/** Live e/acc Chronicle & Intelligence Cost telemetry displayed on the closing signature card. */
export interface VideoReadingTelemetry {
  kardashev: number | null;
  costRatio: number | null;
  costReference: string | null;
  halvingMonths: number | null;
  epochLabel: string;
  epochProgress: number;
  tagline: string;
}

export type EpisodeArchetype = "headline_deep_dive" | "thematic_clash" | "big_release_special";

export type StoryRole = "lead" | "co_lead" | "rapid_hit" | "egg";

export type BeatSection = "hook" | "lead" | "co_lead" | "rapid" | "egg" | "closing";
export type BeatAct = BeatSection;

export const VISUAL_BEAT_TYPES = [
  "cold_open_hook",
  "hero_visual",
  "kpi_metric",
  "comparison_split",
  "source_evidence",
  "editorial_insight",
  "whats_next",
  "rapid_card",
  "egg_punchline",
  "closing_cta",
] as const;
export type VisualBeatType = (typeof VISUAL_BEAT_TYPES)[number];

export const DELIVERY_EMOTIONS = [
  "hook_punch",
  "authoritative",
  "analytical",
  "urgent_brisk",
  "conversational",
  "deadpan_wry",
  "sober_factual",
  "warm_cta",
] as const;
export type DeliveryEmotion = (typeof DELIVERY_EMOTIONS)[number];

export type DeliveryPace = "fast" | "medium" | "measured";

export const SFX_CUES = [
  "none",
  "impact",
  "whoosh",
  "data_pop",
  "rapid_tick",
  "quote_chime",
  "egg_stamp",
  "closing_chime",
] as const;
export type SfxCue = (typeof SFX_CUES)[number];

export const BGM_SECTIONS = [
  "intro_sting",
  "bed_analytical",
  "bed_driving",
  "drop_comedy",
  "outro_swell",
] as const;
export type BgmSection = (typeof BGM_SECTIONS)[number];

export const VISUAL_INTENT_KINDS = [
  "broll_video",
  "editorial_art",
  "source_screenshot",
  "procedural",
] as const;
export type VisualIntentKind = (typeof VISUAL_INTENT_KINDS)[number];

export const FALLBACK_GRAPHICS = [
  "stat_poster",
  "versus_card",
  "entity_badge_matrix",
  "quote_frame",
] as const;
export type FallbackGraphic = (typeof FALLBACK_GRAPHICS)[number];

export type ColorMood = "brand_default" | "heat_alert" | "cool_analytical" | "wry_contrast";

export const WECHAT_VIDEO_LIMITS = {
  brollMax: 2,
  editorialArtMax: 4,
  maxBeats: 16,
  maxKeywords: 4,
  maxBullets: 3,
  captionMax: 1000,
  pinnedCommentMax: 600,
  narrationMax: 300,
  headlineMax: 40,
  coverHeadlineMax: 24,
  spokenCharsPerSecond: 4.5,
  hookTargetMaxSec: 3.5,
  hookWarnMaxSec: 4.2,
  targetMinSec: 60,
  targetMaxSec: 80,
  pacingWarnMaxSec: 95,
} as const;

/** Maps a display token ("128GB", "SQLite", "e-acc.ai") to its TTS phonetic rendering ("一百二十八 G", "S Q Lite"). */
export interface PronunciationHint {
  display: string;
  spoken: string;
}

export interface BeatDelivery {
  emotion: DeliveryEmotion;
  pace: DeliveryPace;
  pauseBeforeMs: number;
  pauseAfterMs: number;
  instructOverride?: string;
}

export interface BeatMetric {
  value: string;
  unit?: string;
  label: string;
  delta?: string;
  sentiment?: "up" | "alert" | "neutral";
  /** Optional grounded numeric trend series for animated SVG sparkline/bar graphics. */
  series?: number[];
}

export interface BeatComparison {
  beforeLabel: string;
  beforeText: string;
  afterLabel: string;
  afterText: string;
  verdict?: string;
}

export interface BeatQuote {
  text: string;
  attribution: string;
  role?: string;
}

export interface BeatEntity {
  name: string;
  role?: string;
  highlight?: boolean;
}

export interface BeatSourceEvidence {
  domain: string;
  sourceName: string;
  firstParty: boolean;
  otherSources?: number;
  highlightExcerpt?: string;
  /** Optional vertical highlight band (percentage 0-100) for document/table screenshots. */
  focusBand?: { yPct: number; hPct: number };
}

export interface BeatCta {
  question: string;
  options?: [string, string];
  siteLabel: string;
  footerNote: string;
}

export interface BeatVisualIntent {
  kind: VisualIntentKind;
  /** English art-directed prompt for Colab GPU FLUX (required for editorial_art / broll_video; zero text/logos). */
  prompt?: string;
  /** English camera/ambient motion directive for I2V B-roll (required for broll_video). */
  motionPrompt?: string;
  /** Non-empty procedural graphic fallback when an image/video asset is unavailable. */
  fallbackGraphic: FallbackGraphic;
  sourceAssetRef?: {
    kind: "illustration" | "article_media" | "article_video" | "preview";
    /** Entry key (for illustration endpoint) or verified media URL. */
    ref: string;
    credit?: string | null;
  };
}

/** One atomic audio + subtitle + motion-graphic beat (typically 2.5-9 seconds). */
export interface StoryboardBeat {
  id: string;
  section: BeatSection;
  type: VisualBeatType;
  entryKey: string | null;
  kicker: string;
  roleLabel?: string;
  headline?: string;
  subline?: string;
  colorMood: ColorMood;

  /** Clean broadcast text shown in subtitles ("128GB", "71.8%", "SQLite"). */
  narrationDisplay: string;
  /** TTS-normalized pronunciation text ("一百二十八 G", "百分之七十一点八", "S Q Lite"). */
  narrationSpoken: string;
  /** Ordered token mapping bridging Forced Alignment on narrationSpoken back to narrationDisplay. */
  pronunciationHints: PronunciationHint[];
  /** Exact substrings of narrationDisplay highlighted in brand heat accent. */
  highlightKeywords: string[];

  delivery: BeatDelivery;
  sfxCue: SfxCue;
  bgmSection: BgmSection;

  // Structured visual payloads (zero-image resilient)
  metric?: BeatMetric;
  comparison?: BeatComparison;
  quote?: BeatQuote;
  bullets?: string[];
  entities?: BeatEntity[];
  sourceEvidence?: BeatSourceEvidence;
  cta?: BeatCta;

  /** Primary article hero / og:image URL harvested from the source article when available. */
  sourceImageUrl?: string;

  visualIntent: BeatVisualIntent;
}

/** Alias shared with visual compositor modules. */
export type VisualBeat = StoryboardBeat;

/** Dedicated high-CTR cover framing spec (fits 9:16, 3:4 profile crop, and 6:7 chat crop Golden Core). */
export interface CoverSpec {
  eyebrow: string;
  hookHeadline: string;
  headlineLines?: [string, string];
  highlightWord?: string;
  teaserStrip: string;
  entryKey: string | null;
  /** English FLUX key-art prompt center-weighted for the 4:3/16:9 hero window inside 3:4 & 6:7 crops; zero text. */
  artPrompt?: string;
}

export interface StoryMediaAsset {
  kind: "image" | "video";
  url: string;
  poster?: string | null;
  width?: number | null;
  height?: number | null;
  alt?: string | null;
}

/** Live hydrated story metadata & media inventory attached when serving a render spec. */
export interface StoryRefAsset {
  key: string;
  role: StoryRole;
  title: string;
  section: string;
  sourceName: string;
  firstParty: boolean;
  otherSources: number;
  hotRank: number | null;
  heat: number | null;
  trend: "up" | "down" | "flat" | "new" | "unknown" | null;
  sourceUrl: string | null;
  sourceIconUrl: string | null;
  hasIllustration: boolean;
  illustrationOrigin: "drawn" | "uploaded" | "source" | "web" | null;
  illustrationCredit: string | null;
  sourceMedia: StoryMediaAsset[];
}

export interface PublishingSpec {
  debateQuestion: string;
  pinnedComment: string;
  hashtags: string[];
  caption: string;
}

export interface CurationDecision {
  entryKey: string;
  title: string;
  role: StoryRole | "skip";
  preScore: number;
  reason: string;
}

export interface QualityReport {
  overallScore: number;
  dimensions: {
    hookStrength: number;
    insightDensity: number;
    audioNaturalness: number;
    visualVariety: number;
    factGrounding: number;
  };
  hardViolations: string[];
  warnings: string[];
  repairedBeats: string[];
  estimatedDurationSec: number;
}

export interface BgmProfile {
  genre: string;
  bpm: number;
  moodArc: string;
}

export interface StoryboardMeta {
  curationDecisions: CurationDecision[];
  qualityReport: QualityReport;
  promptVersions: { plan: string; storyboard: string; repair?: string };
  receiptIds: number[];
}

/** Persisted in `wechat_videos.script` (jsonb) and edited in the Admin Storyboard Studio. */
export interface WechatVideoStoryboard {
  schemaVersion: 2;
  visualStyle?: VideoVisualStyle;
  archetype: EpisodeArchetype;
  episodeThesis: string;
  targetDurationSec: number;
  bgmProfile: BgmProfile;
  cover: CoverSpec;
  beats: StoryboardBeat[];
  publishing: PublishingSpec;
  meta: StoryboardMeta;
}

/** Fact-check status for the 5-second pre-publish red-flag checklist. */
export type FactCheckStatus = "verified" | "check_time" | "needs_review";

export type FactCheckCategory = "number" | "currency" | "version" | "time" | "superlative";

export interface FactCheckClaim {
  id: string;
  beatId: string;
  field: string;
  category: FactCheckCategory;
  claim: string;
  status: FactCheckStatus;
  context: string;
  note: string;
}

export interface FactCheckReport {
  copyHash?: string;
  totalClaims: number;
  verifiedCount: number;
  checkTimeCount: number;
  needsReviewCount: number;
  hasRedFlags: boolean;
  claims: FactCheckClaim[];
}

export interface ChapterTimestamp {
  time: string;
  seconds: number;
  beatId: string;
  section: BeatSection;
  title: string;
}

/** One-fish-many-eats multi-platform publishing package derived deterministically from a storyboard. */
export interface PlatformPublishPack {
  date: string;
  issueNumber: number;
  siteUrl: string;
  dailyUrl: string;
  estimatedDurationSec: number;
  chapters: ChapterTimestamp[];
  factCheck: FactCheckReport;
  platforms: {
    wechatChannels: {
      shortTitle: string;
      caption: string;
      pinnedComment: string;
      hashtags: string[];
    };
    x: {
      tweet: string;
      thread: string[];
      hashtags: string[];
    };
    xiaohongshu: {
      title: string;
      body: string;
      hashtags: string[];
    };
    bilibili: {
      title: string;
      description: string;
      tags: string[];
      chaptersText: string;
    };
    youtube: {
      title: string;
      description: string;
      tags: string[];
      chaptersText: string;
    };
    douyin: {
      caption: string;
      hashtags: string[];
    };
  };
}

/** Returned by `GET /api/wechat-video/:date` — the stored storyboard hydrated with live issue & story assets. */
export interface WechatVideoRenderSpec extends WechatVideoStoryboard {
  date: string;
  issueNumber: number;
  theme: WechatVideoTheme;
  site: string;
  stories: StoryRefAsset[];
  plate?: DailyPlateSpec | null;
  reading?: VideoReadingTelemetry | null;
  factCheck?: FactCheckReport | null;
  publishPack?: PlatformPublishPack | null;
}

// ── Media Pipeline & Visual Compositor Exchange Contracts ─────────────────────

export interface ResolvedVisualAsset {
  kind: "video" | "image";
  /** Relative path inside composition folder (or preview URL in admin preview mode). */
  src: string;
  aspectRatio?: number;
  /** True for tables/screenshots/charts: forces uncropped object-fit:contain source_evidence framing. */
  isDocumentOrChart?: boolean;
  credit?: string | null;
}

export interface TimedWord {
  text: string;
  start: number;
  end: number;
}

export interface MediaBeatResult {
  wavPath: string;
  durationSec: number;
  pauseBeforeSec: number;
  pauseAfterSec: number;
  /** Word timings aligned on narrationSpoken and projected onto narrationDisplay (with -40ms perceptual lead-in). */
  wordsDisplay: TimedWord[];
  asrHeard: string;
  asrWarnings: string[];
  attempts: number;
  visualAsset: ResolvedVisualAsset | null;
}

/** Emitted by the GPU/hybrid media pipeline (`outputs/media-manifest.json`) to the audio master & HyperFrames compositor. */
export interface MediaExecutionResult {
  date: string;
  backend: "colab" | "ssh" | "api-hybrid";
  gpuName: string | null;
  ttsEngine: "cosyvoice3" | "voxcpm2-ctrl" | "qwen3-tts" | "elevenlabs" | "volcengine-seed-tts" | "minimax-speech" | "ark-seed-audio";
  beats: Record<string, MediaBeatResult>;
  coverAsset: { src: string; aspectRatio: number } | null;
  bgmStems: {
    mainPath: string;
    eggPath?: string;
    outroPath?: string;
    bpm: number;
  };
  sfxDir: string;
  timingsMs: Record<string, number>;
}

export interface SubtitleToken {
  text: string;
  at: number;
  end?: number;
  highlight?: boolean;
}

export interface SubtitleClip {
  start: number;
  end: number;
  beatId: string;
  tokens: SubtitleToken[];
}

export interface BeatTiming {
  beatId: string;
  start: number;
  end: number;
  audioStart: number;
  audioEnd: number;
}

/** Resolved frame-accurate timeline consumed by `renderVideoCompositionHtml`. */
export interface VideoCutTiming {
  duration: number;
  beats: BeatTiming[];
  subtitles: SubtitleClip[];
}

/** Runtime type guard separating v2 storyboards from legacy v1 scripts stored before the rebuild. */
export function isStoryboardV2(value: unknown): value is WechatVideoStoryboard {
  return !!value && typeof value === "object" && (value as { schemaVersion?: unknown }).schemaVersion === 2
    && Array.isArray((value as { beats?: unknown }).beats);
}

// WeChat Channels (视频号助手) short-title rules:
// - Length: 6–16 characters
// - Allowed punctuation ONLY: 书名号(《》), 引号(“”), 冒号(：), 加号(+), 问号(？), 百分号(%), 摄氏度(℃), and space (replaces comma).
// - Disallowed: hyphens (-), periods (.), slashes (/), exclamation marks (!/！), parentheses, currency symbols, etc.
const WECHAT_SHORT_TITLE_DISALLOWED_RE = /[^0-9A-Za-z\u4e00-\u9fff 《》“”：:+？%℃]/gu;

function stripUnbalancedPairs(input: string, open: string, close: string): string {
  const chars = Array.from(input);
  const stack: number[] = [];
  const drop = new Set<number>();
  for (let i = 0; i < chars.length; i += 1) {
    if (chars[i] === open) {
      stack.push(i);
    } else if (chars[i] === close) {
      if (stack.length > 0) stack.pop();
      else drop.add(i);
    }
  }
  for (const idx of stack) drop.add(idx);
  return drop.size === 0 ? input : chars.filter((_, i) => !drop.has(i)).join("");
}

function formatSafeFallbackDate(date?: string): string {
  const m = date?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return `${Number(m[2])}月${Number(m[3])}日`;
  return "今日速览";
}

/**
 * Sanitizes any headline into a strictly valid WeChat Channels `短标题` (6–16 chars, official symbol whitelist only).
 * Converts version/decimal patterns naturally (e.g. `GPT-6.3` -> `GPT6点3`, `4.39%` -> `4点39%`) and trims on
 * clause boundaries when possible to avoid dangling truncated fragments. A headline under 6 characters is
 * prefixed with `series`, the name of the video series it belongs to.
 */
export function sanitizeWechatShortTitle(raw: string, fallbackDate?: string, series = "AI早报"): string {
  let s = (raw ?? "")
    .normalize("NFKC")
    // Model/version hyphen between letter and digit: GPT-6.3 -> GPT6.3, Llama-4 -> Llama4
    .replace(/([A-Za-z])-(\d)/g, "$1$2")
    // Decimal or version dot between digits: 6.3 -> 6点3, 4.39% -> 4点39%
    .replace(/(\d)\.(\d)/g, "$1点$2")
    // Multiplier symbol to natural Chinese
    .replace(/×/g, "倍")
    // Normalize allowed punctuation to WeChat Channels' accepted forms
    .replace(/[「『]/g, "“")
    .replace(/[」』]/g, "”")
    .replace(/:/g, "：")
    .replace(/\?/g, "？")
    .replace(/＋/g, "+")
    .replace(/％/g, "%")
    // Replace commas, clause separators, dashes, slashes, and sentence-ending punctuation with spaces
    .replace(/[，,、；;｜|／/·•—–\-~～。.！!\n\r\t]+/g, " ")
    // Strip everything outside the strict WeChat Channels whitelist
    .replace(WECHAT_SHORT_TITLE_DISALLOWED_RE, "")
    .replace(/\s+/g, " ")
    .trim();

  // Balance quotes & book-title marks before measuring length
  s = stripUnbalancedPairs(stripUnbalancedPairs(s, "《", "》"), "“", "”").replace(/\s+/g, " ").trim();

  // Fit within 16 characters, preferring clean space-separated clause drops over mid-word slicing
  if (Array.from(s).length > 16) {
    const tokens = s.split(" ").filter(Boolean);
    let fitted = "";
    if (tokens.length > 1) {
      let acc = "";
      for (const tok of tokens) {
        const candidate = acc ? `${acc} ${tok}` : tok;
        if (Array.from(candidate).length <= 16) {
          acc = candidate;
        } else {
          break;
        }
      }
      if (Array.from(acc).length >= 6) {
        fitted = acc;
      }
    }
    if (!fitted) {
      fitted = Array.from(s).slice(0, 16).join("").trim();
    }
    s = stripUnbalancedPairs(stripUnbalancedPairs(fitted, "《", "》"), "“", "”")
      .replace(/[：:+]+$/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  // Enforce WeChat Channels' minimum 6-character requirement
  if (Array.from(s).length < 6) {
    const prefix = s ? `${series} ${s}` : `${series} ${formatSafeFallbackDate(fallbackDate)}`;
    s = Array.from(prefix).slice(0, 16).join("").trim();
    if (Array.from(s).length < 6) {
      s = `${series} ${formatSafeFallbackDate(fallbackDate)}`;
    }
  }

  return s;
}
