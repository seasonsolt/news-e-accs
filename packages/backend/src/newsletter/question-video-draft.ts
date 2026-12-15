// What the model writes for one 「AI 一问」 episode (plan, storyboard, repair) and how those drafts become a
// storyboard. scripts/question-video-generate-spec.ts goes through here.
//
// The model writes words and picks the picture. Rhythm is not its job: pauses, delivery, sound cues and
// music sections follow from where a beat sits in the episode, so the silence before the answer is always there.
import { z } from "zod";
import {
  BEAT_SECTIONS,
  EPISODE_FORMULAS,
  VISUAL_BEAT_TYPES,
  VISUAL_INTENT_KINDS,
  WECHAT_VIDEO_LIMITS,
  WECHAT_VIDEO_SERIES,
  type BeatDelivery,
  type BeatSection,
  type BgmProfile,
  type BgmSection,
  type CoverSpec,
  type CurationDecision,
  type EpisodeFormula,
  type PublishingSpec,
  type SfxCue,
  type StoryMediaAsset,
  type StoryRole,
  type StoryboardBeat,
  type VisualBeatType,
  type WechatVideoStoryboard,
} from "@aihot/contracts/question-video";
import { SITE } from "@aihot/site";
import {
  applyFinalSafetyGuards,
  auditStoryboard,
  buildCandidateCorpus,
  normalizePronunciation,
  repairIssues,
  type AuditResult,
  type AuditViolation,
  type EvidenceCandidate,
} from "./question-video-audit.ts";

// ── What the model returns ────────────────────────────────────────────────────

export const PlanSchema = z.object({
  formula: z.enum(EPISODE_FORMULAS).catch("misbelief_flip"),
  leadN: z.number().int().min(1),
  supportN: z.number().int().min(1).nullable().optional().catch(null),
  question: z.string().trim().min(4).max(120),
  belief: z.string().trim().min(2).max(120),
  answer: z.string().trim().min(4).max(120),
  takeaway: z.string().trim().min(4).max(120),
  reason: z.string().trim().max(400).catch(""),
});

const PronunciationHintSchema = z.object({
  display: z.string().trim().min(1).max(80),
  spoken: z.string().trim().min(1).max(120),
});

// Lengths are the audit's business: an over-long line comes back as a finding the repair pass can
// fix, where a schema error would lose the whole episode. A malformed payload is dropped and reported
// as missing for the same reason.
export const BeatDraftSchema = z.object({
  id: z.string().trim().min(1).max(40),
  section: z.enum(BEAT_SECTIONS),
  type: z.enum(VISUAL_BEAT_TYPES),
  entryN: z.number().int().min(1).nullable().optional().catch(null),
  headline: z.string().trim().max(120).catch(""),
  colorMood: z.enum(["brand_default", "heat_alert", "cool_analytical", "wry_contrast"]).catch("brand_default"),
  narrationDisplay: z.string().trim().min(1).max(600),
  narrationSpoken: z.string().trim().max(800).optional().catch(undefined),
  pronunciationHints: z.array(PronunciationHintSchema).max(16).catch([]),
  highlightKeywords: z.array(z.string().trim().min(1).max(30)).max(6).catch([]),
  metric: z.object({
    value: z.string().trim().min(1).max(40),
    unit: z.string().trim().max(24).optional().catch(undefined),
    label: z.string().trim().min(1).max(80),
    guess: z.string().trim().max(40).optional().catch(undefined),
    sentiment: z.enum(["up", "alert", "neutral"]).optional().catch(undefined),
  }).optional().catch(undefined),
  comparison: z.object({
    beforeLabel: z.string().trim().min(1).max(24),
    beforeText: z.string().trim().min(1).max(80),
    afterLabel: z.string().trim().min(1).max(24),
    afterText: z.string().trim().min(1).max(80),
  }).optional().catch(undefined),
  steps: z.array(z.object({
    label: z.string().trim().min(1).max(40),
    note: z.string().trim().max(60).optional().catch(undefined),
  })).max(8).optional().catch(undefined),
  sourceEvidence: z.object({
    highlightExcerpt: z.string().trim().max(160).optional().catch(undefined),
    focusBand: z.object({ yPct: z.number().min(0).max(100), hPct: z.number().min(1).max(100) }).optional().catch(undefined),
  }).optional().catch(undefined),
  visualIntent: z.object({
    kind: z.enum(VISUAL_INTENT_KINDS).catch("procedural"),
    prompt: z.string().trim().max(900).optional().catch(undefined),
    motionPrompt: z.string().trim().max(400).optional().catch(undefined),
  }).catch({ kind: "procedural" }),
});

export const CoverDraftSchema = z.object({
  headline: z.string().trim().min(2).max(80),
  headlineLines: z.tuple([z.string().trim().min(1).max(20), z.string().trim().min(1).max(20)]).optional().catch(undefined),
  highlightWord: z.string().trim().max(20).optional().catch(undefined),
  artPrompt: z.string().trim().max(900).optional().catch(undefined),
});

export const PublishingDraftSchema = z.object({
  debateQuestion: z.string().trim().min(2).max(160),
  pinnedComment: z.string().trim().max(WECHAT_VIDEO_LIMITS.pinnedCommentMax).catch(""),
  hashtags: z.array(z.string().trim().min(1).max(32)).max(10).catch([]),
  caption: z.string().trim().max(WECHAT_VIDEO_LIMITS.captionMax).catch(""),
});

export const StoryboardDraftSchema = z.object({
  cover: CoverDraftSchema.optional().catch(undefined),
  beats: z.array(BeatDraftSchema).min(2).max(20),
  publishing: PublishingDraftSchema,
});

const SPINE_LINES = ["question", "belief", "answer", "takeaway"] as const;
type SpineLine = (typeof SPINE_LINES)[number];
const isSpineLine = (field: string): field is SpineLine => (SPINE_LINES as readonly string[]).includes(field);

export const RepairDraftSchema = z.object({
  /** Only the lines it reworded. */
  spine: PlanSchema.pick({ question: true, belief: true, answer: true, takeaway: true }).partial().optional().catch(undefined),
  cover: CoverDraftSchema.optional().catch(undefined),
  beats: z.array(BeatDraftSchema).max(20).default([]),
  publishing: PublishingDraftSchema.optional().catch(undefined),
});

export type PlanDraft = z.infer<typeof PlanSchema>;
export type BeatDraft = z.infer<typeof BeatDraftSchema>;
export type StoryboardDraft = z.infer<typeof StoryboardDraftSchema>;
export type RepairDraft = z.infer<typeof RepairDraftSchema>;

// ── From plan to the episode's spine ──────────────────────────────────────────

/** What both generators know about a candidate news item, on top of its evidence. */
export interface DraftCandidate extends EvidenceCandidate {
  sourceUrl: string | null;
  firstParty: boolean;
  preScore: number;
  hasIllustration?: boolean;
  illustrationCredit?: string | null;
  sourceMedia: StoryMediaAsset[];
}

export interface EpisodePlan<C extends DraftCandidate> {
  formula: EpisodeFormula;
  question: string;
  belief: string;
  answer: string;
  takeaway: string;
  /** The lead first, then the supporting item when there is one. */
  selected: Array<{ candidate: C; role: StoryRole; reason: string }>;
  decisions: CurationDecision[];
}

/**
 * Resolves the plan's numbers to candidates. A plan pointing outside the slate is rejected, not
 * patched: its question was written for a story we cannot identify.
 */
export function normalizePlan<C extends DraftCandidate>(raw: PlanDraft, candidates: readonly C[]): EpisodePlan<C> {
  const lead = candidates[raw.leadN - 1];
  if (!lead) throw new Error(`选题编号 ${raw.leadN} 不在今天的 ${candidates.length} 条候选里。`);
  const support = raw.supportN && raw.supportN !== raw.leadN ? candidates[raw.supportN - 1] ?? null : null;

  const selected: EpisodePlan<C>["selected"] = [
    { candidate: lead, role: "lead", reason: raw.reason || "本期要回答的问题出自这条" },
    ...(support ? [{ candidate: support, role: "support" as const, reason: "作为旁证" }] : []),
  ];
  const roles = new Map(selected.map((s) => [s.candidate.key, s]));
  const decisions: CurationDecision[] = candidates.map((c) => ({
    entryKey: c.key,
    title: c.title,
    role: roles.get(c.key)?.role ?? "skip",
    preScore: c.preScore,
    reason: roles.get(c.key)?.reason ?? "本期只讲一个问题，没有用到这条",
  }));

  return {
    formula: raw.formula,
    question: raw.question,
    belief: raw.belief,
    answer: raw.answer,
    takeaway: raw.takeaway,
    selected,
    decisions,
  };
}

/** The four lines every later pass is held to. */
export function spineBrief(plan: Pick<EpisodePlan<DraftCandidate>, "formula" | "question" | "belief" | "answer" | "takeaway">): string {
  return [
    `讲法（formula）：${plan.formula}`,
    `问题（question）：${plan.question}`,
    `观众的直觉答案（belief）：${plan.belief}`,
    `答案（answer）：${plan.answer}`,
    `带走的一句（takeaway）：${plan.takeaway}`,
  ].join("\n");
}

// ── Rhythm: decided by position, not by the model ─────────────────────────────

const SECTION_RHYTHM: Record<BeatSection, { delivery: BeatDelivery; bgm: BgmSection }> = {
  question: { delivery: { emotion: "hook_punch", pace: "medium", pauseBeforeMs: 120, pauseAfterMs: 420 }, bgm: "intro_sting" },
  belief: { delivery: { emotion: "conversational", pace: "medium", pauseBeforeMs: 200, pauseAfterMs: 380 }, bgm: "bed_analytical" },
  turn: { delivery: { emotion: "analytical", pace: "medium", pauseBeforeMs: 320, pauseAfterMs: 300 }, bgm: "bed_analytical" },
  explain: { delivery: { emotion: "analytical", pace: "medium", pauseBeforeMs: 240, pauseAfterMs: 320 }, bgm: "bed_analytical" },
  answer: {
    delivery: { emotion: "authoritative", pace: "measured", pauseBeforeMs: WECHAT_VIDEO_LIMITS.answerPauseMs, pauseAfterMs: 520 },
    bgm: "bed_analytical",
  },
  caveat: { delivery: { emotion: "sober_factual", pace: "medium", pauseBeforeMs: 300, pauseAfterMs: 380 }, bgm: "bed_analytical" },
  takeaway: { delivery: { emotion: "warm_cta", pace: "measured", pauseBeforeMs: 520, pauseAfterMs: 600 }, bgm: "outro_swell" },
};

const TYPE_SFX: Record<VisualBeatType, SfxCue> = {
  question_card: "impact",
  belief_card: "none",
  evidence_shot: "whoosh",
  number_reveal: "data_pop",
  contrast_pair: "none",
  mechanism_steps: "step_tick",
  picture_beat: "none",
  answer_card: "reveal_chime",
  caveat_card: "none",
  takeaway_card: "closing_chime",
};

/** How long a number stays up after it is said, so it can be read; numbers are often the last words of a line. */
const NUMBER_HOLD_MS = 700;

/** A beat before it has its delivery, sound cue and music section. */
export type UnpacedBeat = Omit<StoryboardBeat, "delivery" | "sfxCue" | "bgmSection">;

/** Gives every beat its delivery, sound cue and music section, from where it sits in the episode. */
export function paceBeats(beats: readonly UnpacedBeat[]): StoryboardBeat[] {
  let beliefStruck = false;
  return beats.map((b) => {
    const rhythm = SECTION_RHYTHM[b.section];
    // The belief is crossed out once, as the first turn begins.
    const strike = b.section === "turn" && !beliefStruck;
    if (strike) beliefStruck = true;
    return {
      ...b,
      delivery: {
        ...rhythm.delivery,
        pauseAfterMs: Math.max(rhythm.delivery.pauseAfterMs, b.type === "number_reveal" ? NUMBER_HOLD_MS : 0),
      },
      sfxCue: strike ? "strike" : TYPE_SFX[b.type],
      bgmSection: rhythm.bgm,
    };
  });
}

export const DEFAULT_BGM_PROFILE: BgmProfile = {
  genre: "morning_observatory",
  bpm: 96,
  moodArc: "curious_open -> patient_build -> clear_resolve",
};

// ── From drafts to a storyboard ───────────────────────────────────────────────

const clip = (s: string, max: number): string => {
  const chars = Array.from(s.trim());
  return chars.length <= max ? chars.join("") : `${chars.slice(0, max - 1).join("")}…`;
};

const hostOf = (url: string | null | undefined): string => {
  if (!url) return "";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};

/** The spine line a card shows when the model left its headline empty. */
function spineHeadline(type: VisualBeatType, spine: Pick<EpisodePlan<DraftCandidate>, "question" | "belief" | "answer" | "takeaway">): string {
  if (type === "question_card") return spine.question;
  if (type === "belief_card") return spine.belief;
  if (type === "answer_card") return spine.answer;
  if (type === "takeaway_card") return spine.takeaway;
  return "";
}

export function hydrateDraftBeat<C extends DraftCandidate>(
  raw: BeatDraft,
  plan: EpisodePlan<C>,
  siteHost: string,
): UnpacedBeat {
  const lead = plan.selected[0]!.candidate;
  const cand = raw.entryN ? plan.selected[raw.entryN - 1]?.candidate ?? lead : lead;
  const { narrationSpoken, pronunciationHints } = normalizePronunciation(
    raw.narrationDisplay,
    raw.narrationSpoken,
    raw.pronunciationHints,
  );
  const highlightKeywords = raw.highlightKeywords
    .filter((kw) => raw.narrationDisplay.includes(kw))
    .slice(0, WECHAT_VIDEO_LIMITS.maxKeywords);

  // A picture of the source belongs to the beats that show the news itself.
  const wantsSource = raw.type === "evidence_shot" || raw.visualIntent.kind === "source_screenshot";
  let sourceAssetRef: StoryboardBeat["visualIntent"]["sourceAssetRef"];
  const primaryMedia = cand.sourceMedia[0];
  if (wantsSource) {
    if (cand.hasIllustration) {
      sourceAssetRef = { kind: "illustration", ref: cand.key, credit: cand.illustrationCredit ?? null };
    } else if (primaryMedia) {
      sourceAssetRef = {
        kind: primaryMedia.kind === "video" ? "article_video" : "article_media",
        ref: primaryMedia.poster ?? primaryMedia.url,
        credit: cand.sourceUrl ?? cand.sourceName,
      };
    }
  }
  const visualKind = raw.visualIntent.kind === "source_screenshot" && !sourceAssetRef ? "procedural" : raw.visualIntent.kind;

  const sourceEvidence = raw.type === "evidence_shot"
    ? {
        domain: hostOf(cand.sourceUrl) || cand.sourceName || siteHost,
        sourceName: cand.sourceName || SITE.name,
        firstParty: cand.firstParty,
        ...(cand.otherSources ? { otherSources: cand.otherSources } : {}),
        ...(raw.sourceEvidence?.highlightExcerpt ? { highlightExcerpt: raw.sourceEvidence.highlightExcerpt } : {}),
        ...(raw.sourceEvidence?.focusBand ? { focusBand: raw.sourceEvidence.focusBand } : {}),
      }
    : undefined;

  return {
    id: raw.id,
    section: raw.section,
    type: raw.type,
    entryKey: cand.key,
    headline: raw.headline || spineHeadline(raw.type, plan),
    colorMood: raw.colorMood,
    narrationDisplay: raw.narrationDisplay,
    narrationSpoken,
    pronunciationHints,
    highlightKeywords,
    ...(raw.metric ? { metric: raw.metric } : {}),
    ...(raw.comparison ? { comparison: raw.comparison } : {}),
    ...(raw.steps?.length ? { steps: raw.steps.slice(0, WECHAT_VIDEO_LIMITS.stepsMax) } : {}),
    ...(sourceEvidence ? { sourceEvidence } : {}),
    ...(sourceAssetRef && primaryMedia && !cand.hasIllustration ? { sourceImageUrl: primaryMedia.poster ?? primaryMedia.url } : {}),
    visualIntent: {
      kind: visualKind,
      ...(raw.visualIntent.prompt ? { prompt: raw.visualIntent.prompt } : {}),
      ...(raw.visualIntent.motionPrompt ? { motionPrompt: raw.visualIntent.motionPrompt } : {}),
      ...(sourceAssetRef ? { sourceAssetRef } : {}),
    },
  };
}

export function normalizeHashtags(tags: readonly string[]): string[] {
  const out: string[] = [];
  for (const t of [WECHAT_VIDEO_SERIES, "人工智能", ...tags]) {
    const clean = "#" + t.trim().replace(/^#+/, "").replace(/\s+/g, "");
    if (clean.length > 1 && !out.includes(clean)) out.push(clean);
  }
  return out.slice(0, 7);
}

function coverFrom<C extends DraftCandidate>(draft: StoryboardDraft["cover"], plan: EpisodePlan<C>): CoverSpec {
  const headline = draft?.headline || plan.question;
  return {
    headline,
    ...(draft?.headlineLines ? { headlineLines: draft.headlineLines } : {}),
    ...(draft?.highlightWord && headline.includes(draft.highlightWord) ? { highlightWord: draft.highlightWord } : {}),
    entryKey: plan.selected[0]!.candidate.key,
    ...(draft?.artPrompt ? { artPrompt: draft.artPrompt } : {}),
  };
}

function publishingFrom<C extends DraftCandidate>(
  draft: z.infer<typeof PublishingDraftSchema>,
  plan: EpisodePlan<C>,
  siteHost: string,
): PublishingSpec {
  const hashtags = normalizeHashtags(draft.hashtags);
  const sources = plan.selected.map((s) => `· ${s.candidate.title}（${s.candidate.sourceName}）`);
  return {
    debateQuestion: draft.debateQuestion,
    pinnedComment: clip(
      draft.pinnedComment || `${draft.debateQuestion}\n\n这条新闻的原文和出处：微信搜公众号「${SITE.name}」，或访问 ${siteHost}。`,
      WECHAT_VIDEO_LIMITS.pinnedCommentMax,
    ),
    hashtags,
    caption: clip(
      draft.caption || [plan.question, "", "这期讲的新闻：", ...sources, "", hashtags.join(" ")].join("\n"),
      WECHAT_VIDEO_LIMITS.captionMax,
    ),
  };
}

/** The storyboard as drafted, before any audit: quality report and duration are filled in by the caller. */
export function assembleStoryboard<C extends DraftCandidate>(input: {
  plan: EpisodePlan<C>;
  draft: StoryboardDraft;
  siteHost: string;
  promptVersions: { plan: string; storyboard: string };
  receiptIds?: readonly number[];
}): WechatVideoStoryboard {
  const { plan, draft, siteHost } = input;
  return {
    schemaVersion: 3,
    visualStyle: "editorial_plate",
    formula: plan.formula,
    question: plan.question,
    belief: plan.belief,
    answer: plan.answer,
    takeaway: plan.takeaway,
    targetDurationSec: Math.round((WECHAT_VIDEO_LIMITS.targetMinSec + WECHAT_VIDEO_LIMITS.targetMaxSec) / 2),
    bgmProfile: { ...DEFAULT_BGM_PROFILE },
    cover: coverFrom(draft.cover, plan),
    beats: paceBeats(draft.beats.map((b) => hydrateDraftBeat(b, plan, siteHost))),
    publishing: publishingFrom(draft.publishing, plan, siteHost),
    meta: {
      curationDecisions: plan.decisions,
      qualityReport: {
        overallScore: 0,
        dimensions: { questionStrength: 0, arcCompleteness: 0, plainSpeech: 0, screenFocus: 0, factGrounding: 0 },
        hardViolations: [],
        warnings: [],
        repairedBeats: [],
        estimatedDurationSec: 0,
      },
      promptVersions: input.promptVersions,
      receiptIds: [...(input.receiptIds ?? [])],
    },
  };
}

// ── Repair ────────────────────────────────────────────────────────────────────

/** A stored beat in the shape the model writes, so a repair returns what a first draft would. */
function beatAsDraft<C extends DraftCandidate>(beat: StoryboardBeat, plan: EpisodePlan<C>) {
  const entryN = plan.selected.findIndex((s) => s.candidate.key === beat.entryKey) + 1 || 1;
  return {
    id: beat.id,
    section: beat.section,
    type: beat.type,
    entryN,
    headline: beat.headline,
    colorMood: beat.colorMood,
    narrationDisplay: beat.narrationDisplay,
    narrationSpoken: beat.narrationSpoken,
    pronunciationHints: beat.pronunciationHints,
    highlightKeywords: beat.highlightKeywords,
    ...(beat.metric ? { metric: beat.metric } : {}),
    ...(beat.comparison ? { comparison: beat.comparison } : {}),
    ...(beat.steps ? { steps: beat.steps } : {}),
    ...(beat.sourceEvidence?.highlightExcerpt ? { sourceEvidence: { highlightExcerpt: beat.sourceEvidence.highlightExcerpt } } : {}),
    visualIntent: {
      kind: beat.visualIntent.kind,
      ...(beat.visualIntent.prompt ? { prompt: beat.visualIntent.prompt } : {}),
      ...(beat.visualIntent.motionPrompt ? { motionPrompt: beat.visualIntent.motionPrompt } : {}),
    },
  };
}

/**
 * The user message of a repair pass, or null when the audit left nothing to rewrite. A finding about
 * the episode as a whole (a missing section, too many names, too long) cannot be fixed beat by beat,
 * so the model then gets every beat and returns the full list.
 */
export function repairBrief<C extends DraftCandidate>(
  storyboard: WechatVideoStoryboard,
  audit: AuditResult,
  plan: EpisodePlan<C>,
): { user: string; wholeEpisode: boolean; issues: AuditViolation[] } | null {
  const issues = repairIssues(audit);
  if (!issues.length) return null;
  // A finding on one of the four lines is fixed by rewording that line; anything else found on the
  // episode (a missing section, too many terms, too long) needs its beats back in order.
  const spineLines = SPINE_LINES.filter((k) => issues.some((v) => v.beatId === "episode" && v.field === k));
  const wholeEpisode = issues.some((v) => v.beatId === "episode" && !isSpineLine(v.field));
  const failing = new Set(issues.map((v) => v.beatId));
  const beats = wholeEpisode ? storyboard.beats : storyboard.beats.filter((b) => failing.has(b.id));
  const user = [
    spineBrief(storyboard),
    "",
    "没通过质检的地方：",
    ...issues.map((v) => `- [${v.hard ? "硬错误" : "警告"}][${v.beatId}.${v.field}] ${v.detail}`),
    "",
    spineLines.length ? `待修复的四句话 JSON（只返回这几句，放在 spine 里）：\n${JSON.stringify(Object.fromEntries(spineLines.map((k) => [k, storyboard[k]])))}` : "",
    failing.has("cover") ? `待修复封面 JSON：\n${JSON.stringify({ headline: storyboard.cover.headline, highlightWord: storyboard.cover.highlightWord })}` : "",
    wholeEpisode
      ? `整条重排：下面是全部 beats，按播放顺序返回修好后的完整 beats 数组，可以增删拍。\n${JSON.stringify(beats.map((b) => beatAsDraft(b, plan)))}`
      : beats.length ? `待修复 beats JSON（只返回这些，保持原 id）：\n${JSON.stringify(beats.map((b) => beatAsDraft(b, plan)))}` : "",
    failing.has("publishing") ? `待修复 publishing JSON：\n${JSON.stringify(storyboard.publishing)}` : "",
    "",
    "核查用原文证据（只能引用这里出现的事实、公司和数字）：",
    ...plan.selected.map((sel, k) => `【条目 ${k + 1}：${sel.candidate.title}】\n${clip(buildCandidateCorpus(sel.candidate), 2400)}`),
  ].filter((line, i, all) => line !== "" || all[i - 1] !== "").join("\n");
  return { user, wholeEpisode, issues };
}

/**
 * Applies a repair draft. Beat by beat, rewritten beats replace the ones with the same id; for a
 * whole-episode repair the returned list replaces all beats. Cover and publishing replace whole.
 * A reworded spine line takes the card that showed it word for word along with it.
 */
export function applyRepair<C extends DraftCandidate>(
  storyboard: WechatVideoStoryboard,
  repair: RepairDraft,
  plan: EpisodePlan<C>,
  siteHost: string,
  wholeEpisode = false,
): { storyboard: WechatVideoStoryboard; repairedBeats: string[] } {
  const patches = new Map(repair.beats.map((b) => [b.id, b]));
  const repairedBeats: string[] = [];
  const replaceAll = wholeEpisode && repair.beats.length >= WECHAT_VIDEO_LIMITS.minBeats;
  const spine = { question: storyboard.question, belief: storyboard.belief, answer: storyboard.answer, takeaway: storyboard.takeaway };
  for (const k of SPINE_LINES) if (repair.spine?.[k]) spine[k] = repair.spine[k];
  // What is written now falls back on the lines as they now stand, not as the plan first had them.
  const planNow = { ...plan, ...spine };
  const withSpine = (b: UnpacedBeat): UnpacedBeat =>
    b.headline && b.headline === spineHeadline(b.type, storyboard) ? { ...b, headline: spineHeadline(b.type, spine) } : b;
  const beats = paceBeats((replaceAll
    ? repair.beats.map((b) => {
        repairedBeats.push(b.id);
        return hydrateDraftBeat(b, planNow, siteHost);
      })
    : storyboard.beats.map((orig): UnpacedBeat => {
        const patch = patches.get(orig.id);
        if (!patch) return orig;
        repairedBeats.push(orig.id);
        // A repair rewrites a beat's words; it does not move the beat to another story.
        return { ...hydrateDraftBeat(patch, planNow, siteHost), entryKey: orig.entryKey };
      })).map(withSpine));
  return {
    storyboard: {
      ...storyboard,
      ...spine,
      ...(repair.cover ? { cover: { ...coverFrom(repair.cover, planNow), entryKey: storyboard.cover.entryKey } } : {}),
      beats,
      ...(repair.publishing
        ? {
            publishing: publishingFrom(
              {
                ...repair.publishing,
                pinnedComment: repair.publishing.pinnedComment || storyboard.publishing.pinnedComment,
                caption: repair.publishing.caption || storyboard.publishing.caption,
              },
              planNow,
              siteHost,
            ),
          }
        : {}),
    },
    repairedBeats,
  };
}

/**
 * Clamps the storyboard, audits what is left and writes the result into its quality report. Hard
 * findings that survived are kept visible for the reviewer; nothing is silently replaced.
 */
export function sealStoryboard<C extends DraftCandidate>(
  draft: WechatVideoStoryboard,
  plan: EpisodePlan<C>,
  episode: { date: string; issueNumber: number; site: string },
  record: { repairedBeats: readonly string[]; promptVersions: WechatVideoStoryboard["meta"]["promptVersions"]; receiptIds?: readonly number[] },
): { storyboard: WechatVideoStoryboard; audit: AuditResult } {
  const evidence = new Map(plan.selected.map((sel) => [sel.candidate.key, sel.candidate]));
  const guarded = applyFinalSafetyGuards(draft, evidence);
  const audit = auditStoryboard(guarded, evidence, episode);
  return {
    audit,
    storyboard: {
      ...guarded,
      targetDurationSec: audit.report.estimatedDurationSec,
      meta: {
        curationDecisions: plan.decisions,
        qualityReport: {
          ...audit.report,
          warnings: [...audit.report.warnings, ...audit.report.hardViolations.map((h) => `需人工复核：${h}`)],
          repairedBeats: [...record.repairedBeats],
        },
        promptVersions: record.promptVersions,
        receiptIds: [...(record.receiptIds ?? [])],
      },
    },
  };
}
