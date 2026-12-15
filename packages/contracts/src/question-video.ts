// Contract of the 视频号 (WeChat Channels) series 「AI 一问」, a theme of its own next to the daily news video
// (./wechat-video.ts; the two share names on purpose but not a format). One episode answers one question a
// layperson would ask about one news event, in a fixed order of beats:
//   question → belief → turn → explain → answer → caveat → takeaway
// It is what the writer (packages/backend/src/newsletter/question-video-draft.ts), the audit
// (question-video-audit.ts), the HyperFrames composition (question-video-composition.ts) and the renderer
// (scripts/question-video.ts) agree on.

import { sanitizeWechatShortTitle as sanitizeShortTitle } from "./wechat-video.ts";

/** Series name shown in captions, hashtags and the short-title fallback. */
export const WECHAT_VIDEO_SERIES = "AI 一问";
/** On every frame: generated pictures and a synthetic voice are labelled as such where they are shown. */
export const WECHAT_VIDEO_AI_NOTICE = "AI 生成 · AI 配音";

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

/**
 * How the episode earns its answer.
 * - misbelief_flip: say the viewer's intuitive answer out loud, then break it with the news.
 * - one_number: one number carries the episode; the viewer guesses before it is revealed.
 */
export const EPISODE_FORMULAS = ["misbelief_flip", "one_number"] as const;
export type EpisodeFormula = (typeof EPISODE_FORMULAS)[number];

/** `lead` is the one news event the episode is about; `support` is at most one more item used as evidence. */
export type StoryRole = "lead" | "support";

/** Beats run in this order. Only `explain` repeats. */
export const BEAT_SECTIONS = ["question", "belief", "turn", "explain", "answer", "caveat", "takeaway"] as const;
export type BeatSection = (typeof BEAT_SECTIONS)[number];

/** One focal element per beat; the subtitle carries everything else. */
export const VISUAL_BEAT_TYPES = [
  "question_card",
  "belief_card",
  "evidence_shot",
  "number_reveal",
  "contrast_pair",
  "mechanism_steps",
  "picture_beat",
  "answer_card",
  "caveat_card",
  "takeaway_card",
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
  "step_tick",
  "strike",
  "reveal_chime",
  "closing_chime",
] as const;
export type SfxCue = (typeof SFX_CUES)[number];

export const BGM_SECTIONS = [
  "intro_sting",
  "bed_analytical",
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

export type ColorMood = "brand_default" | "heat_alert" | "cool_analytical" | "wry_contrast";

export const WECHAT_VIDEO_LIMITS = {
  /** Generated pictures per episode: one moving clip, and four stills of which one is the cover's. */
  brollMax: 1,
  editorialArtMax: 4,
  minBeats: 6,
  maxBeats: 12,
  maxKeywords: 3,
  captionMax: 1000,
  pinnedCommentMax: 600,
  /** Spoken characters in one beat: longer than this is two thoughts. */
  narrationMax: 90,
  /** On-screen characters of the question, the answer and the takeaway. */
  questionMax: 22,
  answerMax: 24,
  takeawayMax: 24,
  /** On-screen characters of every other beat's one line. */
  headlineMax: 14,
  stepsMin: 2,
  stepsMax: 4,
  stepLabelMax: 8,
  /** Distinct proper nouns and abbreviations a layperson has to carry through the episode. */
  jargonMax: 3,
  /** Figures spoken in the episode. */
  numbersMax: 3,
  spokenCharsPerSecond: 4.5,
  hookTargetMaxSec: 3.5,
  hookWarnMaxSec: 4.2,
  /** The turn has to start before the average viewer leaves. */
  turnByMaxSec: 12,
  /** Silence before the answer is spoken. */
  answerPauseMs: 800,
  targetMinSec: 50,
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
  /** What a layperson would guess, shown before the value ("几十页？"). */
  guess?: string;
  sentiment?: "up" | "alert" | "neutral";
}

export interface BeatComparison {
  beforeLabel: string;
  beforeText: string;
  afterLabel: string;
  afterText: string;
}

/** One node of a mechanism chain, lit in order while the beat is spoken. */
export interface BeatStep {
  label: string;
  note?: string;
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

export interface BeatVisualIntent {
  kind: VisualIntentKind;
  /** English art-directed prompt for Colab GPU FLUX (required for editorial_art / broll_video; zero text/logos). */
  prompt?: string;
  /** English camera/ambient motion directive for I2V B-roll (required for broll_video). */
  motionPrompt?: string;
  sourceAssetRef?: {
    kind: "illustration" | "article_media" | "article_video" | "preview";
    /** Entry key (for illustration endpoint) or verified media URL. */
    ref: string;
    credit?: string | null;
  };
}

/** One atomic audio + subtitle + picture beat (typically 3-10 seconds). */
export interface StoryboardBeat {
  id: string;
  section: BeatSection;
  type: VisualBeatType;
  entryKey: string | null;
  /** The one line on screen besides the subtitle. */
  headline: string;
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

  // Structured payloads of the focal element
  metric?: BeatMetric;
  comparison?: BeatComparison;
  steps?: BeatStep[];
  sourceEvidence?: BeatSourceEvidence;

  /** Primary article hero / og:image URL harvested from the source article when available. */
  sourceImageUrl?: string;

  visualIntent: BeatVisualIntent;
}

/** Cover framing spec (fits 9:16, 3:4 profile crop, and 6:7 chat crop Golden Core): the question, nothing else. */
export interface CoverSpec {
  headline: string;
  headlineLines?: [string, string];
  highlightWord?: string;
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
  /** The arguable question for the comments; it is never spoken or shown in the video. */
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
    questionStrength: number;
    arcCompleteness: number;
    plainSpeech: number;
    screenFocus: number;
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

/** One episode as written and audited; `render-spec.json` is this plus the day's issue and story assets. */
export interface WechatVideoStoryboard {
  schemaVersion: 3;
  visualStyle?: VideoVisualStyle;
  formula: EpisodeFormula;
  /** The episode's spine, written before any beat: the beats exist to carry these four lines. */
  question: string;
  belief: string;
  answer: string;
  takeaway: string;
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

/** What scripts/question-video-generate-spec.ts writes and the renderer reads: the storyboard with the day's issue & story assets. */
export interface WechatVideoRenderSpec extends WechatVideoStoryboard {
  date: string;
  issueNumber: number;
  theme: WechatVideoTheme;
  site: string;
  stories: StoryRefAsset[];
  plate?: DailyPlateSpec | null;
  factCheck?: FactCheckReport | null;
  publishPack?: PlatformPublishPack | null;
}

// ── Media Pipeline & Visual Compositor Exchange Contracts ─────────────────────

export interface ResolvedVisualAsset {
  kind: "video" | "image";
  /** Relative path inside the composition folder. */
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

/** Runtime type guard: rows written before the one-question format (schemaVersion 1 and 2) are not storyboards. */
export function isStoryboard(value: unknown): value is WechatVideoStoryboard {
  return !!value && typeof value === "object" && (value as { schemaVersion?: unknown }).schemaVersion === 3
    && Array.isArray((value as { beats?: unknown }).beats);
}

/** A valid 视频号 短标题 (6–16 characters) for an episode. A headline that is too short is prefixed with the series name. */
export function sanitizeWechatShortTitle(raw: string, fallbackDate?: string): string {
  return sanitizeShortTitle(raw, fallbackDate, WECHAT_VIDEO_SERIES.replace(/\s+/g, ""));
}
