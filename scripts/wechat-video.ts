// Cuts the broadcast-grade 视频号 「AI 早报」 video (1080×1920) & dual-crop covers (9:16 + 3:4):
//   1) Loads a v2 Storyboard (`WechatVideoRenderSpec`) from e-acc.ai (`GET /api/wechat-video/:date`) or `--spec <json>`
//   2) Normalizes ZH+EN tech phonetics (`industry/tts-lexicon.json` + `scripts/wechat-video-phonetics.ts`)
//   3) Synthesizes Voice + Forced Alignment + ASR QA (+ Editorial Art, I2V B-Roll & ACE-Step 1.5 BGM on GPU)
//      via pluggable backend:
//        - `colab`  : Colab Pro+ CLI (`H100|A100|G4|L4`) running `scripts/colab-media-worker.py` with orphan protection
//        - `ssh`    : NVIDIA CUDA host (`WECHAT_VIDEO_HOST`, e.g. `y15` RTX 4070 8 GB offline `HF_HUB_OFFLINE=1`)
//        - `hybrid` : Zero-GPU ElevenLabs `eleven_v3` Creator API (`/with-timestamps` + PLS dict) + local DSP audio
//   4) Mixes 3-bus mobile broadcast master (-14 LUFS / -1.0 dBTP linear 2-pass loudnorm) + 8-cue Micro-SFX
//   5) Pre-extends Track-0 B-roll loops seamlessly, lints & renders via HyperFrames v0.8.162, outputs MP4 + covers
//
// Usage:
//   npm run wechat-video -- [YYYY-MM-DD] [--spec <path.json>] [--style editorial|obsidian] [--plate <path>]
//     [--assets-dir <dir>] [--out <folder>] [--backend auto|colab|ssh|hybrid] [--gpu A100|H100|G4|L4]
//     [--keep-warm] [--ssh-host <host>] [--voice-engine auto|cosyvoice3|voxcpm2-ctrl|qwen3-tts|elevenlabs]
//     [--ref-audio <wav>] [--tempo 1.0] [--fps 30|60] [--serif-font <path>] [--no-broll] [--mint-sfx]
//     [--base https://e-acc.ai]
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { copyFile, cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { calendarDate } from "@aihot/contracts/time";
import {
  isStoryboardV2,
  WECHAT_VIDEO_LIMITS,
  type BeatTiming,
  type MediaBeatResult,
  type MediaExecutionResult,
  type ResolvedVisualAsset,
  type StoryboardBeat,
  type SubtitleClip,
  type VideoCutTiming,
  type VideoVisualStyle,
  type WechatVideoRenderSpec,
} from "@aihot/contracts/wechat-video";
import { SITE } from "@aihot/site";
import { extractDailyPlatePalette } from "../packages/backend/src/newsletter/daily-palette.ts";
import {
  COVER_3X4_CROP,
  renderCover16x9Html,
  renderCoverHtml,
  renderVideoComposition16x9Html,
  renderVideoCompositionHtml,
  type CompositionFonts,
} from "../packages/backend/src/newsletter/wechat-video-composition.ts";
import { buildBeatSubtitles, formatSubtitlesSrt, mergeSubtitlesForLandscape, SUBTITLE_MAX_EM_16X9 } from "../packages/backend/src/newsletter/wechat-video-subtitles.ts";
import {
  assembleSectionAwareBgm,
  extendBrollForTrack0,
  masterBroadcastAudio,
  probeMediaDuration,
  tightenBeatVoice,
  type BgmSectionSpan,
  type SfxEvent,
} from "./wechat-video-audio.ts";
import { synthesizeWithElevenLabs } from "./wechat-video-elevenlabs.ts";
import { isSafePublicUrl, writePublishPackArtifacts } from "./wechat-video-generate-spec.ts";
import { loadTtsLexicon, normalizeForTts, verifyAsrTranscript } from "./wechat-video-phonetics.ts";
import { reviewPacing, runVisualQa } from "./wechat-video-qa.ts";
import {
  resolveHybridTtsProvider,
  synthesizeWithArkSeedAudio,
  synthesizeWithMiniMax,
  synthesizeWithVolcengine,
} from "./wechat-video-tts-cn.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const CACHE_ROOT = path.join(homedir(), ".cache", "e-acc-video");
const HYPERFRAMES = "hyperframes@0.8.162";
const GSAP_VERSION = "3.14.2";
const GSAP_URL = `https://cdn.jsdelivr.net/npm/gsap@${GSAP_VERSION}/dist/gsap.min.js`;

const expand = (p: string) => path.resolve(p.replace(/^~(?=\/|$)/, homedir()));
const arg = (name: string) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : undefined;
};
const hasFlag = (name: string) => process.argv.includes(name);

function fail(message: string): never {
  console.error(`wechat-video: ${message}`);
  process.exit(1);
}

function sha256(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex").slice(0, 20);
}

function run(
  cmd: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; cwd?: string; onStdoutLine?: (line: string) => void; inheritStderr?: boolean } = {},
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["ignore", "pipe", options.inheritStderr ? "inherit" : "pipe"],
    });
    let stdout = "";
    let stderr = "";
    if (child.stdout) {
      if (options.onStdoutLine) {
        createInterface({ input: child.stdout }).on("line", (line) => {
          stdout += line + "\n";
          options.onStdoutLine!(line);
        });
      } else {
        child.stdout.on("data", (d: Buffer) => { stdout += d.toString(); });
      }
    }
    child.stderr?.on("data", (d: Buffer) => { stderr = (stderr + d.toString()).slice(-6000); });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolve({ stdout, stderr })
        : reject(new Error(`${cmd} ${args.slice(0, 3).join(" ")} exited ${code}\n${stderr.slice(-3000)}`)),
    );
  });
}

async function existsNonEmpty(filePath: string, minBytes = 64): Promise<boolean> {
  return stat(filePath).then((s) => s.size >= minBytes).catch(() => false);
}

/** Parses `--formats` / WECHAT_VIDEO_FORMATS ("9x16,16x9"). 9:16 is always rendered as the primary WeChat Channels master. */
function parseFormats(raw: string | undefined): { landscape: boolean } {
  const tokens = (raw ?? "9x16,16x9")
    .toLowerCase()
    .split(/[\s,]+/)
    .map((t) => t.replace(":", "x"))
    .filter(Boolean);
  return { landscape: tokens.includes("16x9") };
}

/**
 * SSRF-safe download of a harvested article og:image into the render workdir so Chromium/HyperFrames loads it
 * locally (public http/https only, redirects re-validated, raster JPEG/PNG/WebP only, 6s timeout, <= 8 MB).
 */
async function downloadSourceImage(rawUrl: string, destBase: string): Promise<string | null> {
  if (/(?:^|[\/_.-])(?:favicon|icon|logo|avatar|sprite|pixel)(?:[\/_.-]|$)/i.test(rawUrl.split("?")[0] ?? rawUrl)) return null;
  const proxied = /\/api\/img-proxy\?/.test(rawUrl) ? new URL(rawUrl).searchParams.get("u") ?? "" : "";
  if (proxied && /(?:^|[\/_.-])(?:favicon|icon|logo|avatar|sprite|pixel)(?:[\/_.-]|$)/i.test(proxied.split("?")[0] ?? proxied)) return null;
  let current = rawUrl;
  try {
    for (let hop = 0; hop <= 3; hop++) {
      const safe = await isSafePublicUrl(current);
      if (!safe) return null;
      const res = await fetch(safe.href, {
        redirect: "manual",
        headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) e-acc.ai video renderer", accept: "image/avif,image/webp,image/png,image/jpeg,*/*;q=0.5" },
        signal: AbortSignal.timeout(6_000),
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc) return null;
        current = new URL(loc, safe).href;
        continue;
      }
      if (!res.ok) return null;
      const ct = (res.headers.get("content-type") ?? "").toLowerCase();
      const len = Number(res.headers.get("content-length") ?? 0);
      if (len > 8 * 1024 * 1024) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 4096 || buf.length > 8 * 1024 * 1024) return null;
      const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
      const isPng = buf.subarray(0, 4).toString("hex") === "89504e47";
      const isWebp = buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP";
      if (!isJpeg && !isPng && !isWebp) return null;
      if (ct.includes("svg")) return null;
      const ext = isPng ? ".png" : isWebp ? ".webp" : ".jpg";
      // Reject site icons / logos / tiny trackers: editorial frames need a real photo-sized raster.
      const meta = await sharp(buf).metadata().catch(() => null);
      if (!meta?.width || !meta.height || meta.width < 480 || meta.height < 250) return null;
      const ratio = meta.width / meta.height;
      if (ratio < 0.45 || ratio > 3.2) return null;
      const target = `${destBase}${ext}`;
      await writeFile(target, buf);
      return target;
    }
  } catch {
    return null;
  }
  return null;
}

/** Downloads GSAP 3.14.2 once into ~/.cache/e-acc-video/vendor/ for deterministic offline HyperFrames renders. */
async function ensureLocalGsap(): Promise<string | null> {
  const dir = path.join(CACHE_ROOT, "vendor");
  const file = path.join(dir, `gsap-${GSAP_VERSION}.min.js`);
  if (await existsNonEmpty(file, 10_000)) return file;
  await mkdir(dir, { recursive: true });
  try {
    const res = await fetch(GSAP_URL, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    const text = await res.text();
    if (text.length < 10_000) return null;
    await writeFile(file, text, "utf8");
    return file;
  } catch {
    return null;
  }
}

/** Ensures the 7 broadcast Micro-SFX WAVs exist in ~/.cache/e-acc-video/sfx/ (optional ElevenLabs v2 mint). */
async function ensureSfxKit(mintElevenLabs: boolean): Promise<string> {
  const sfxDir = path.join(CACHE_ROOT, "sfx");
  const args = [path.join(HERE, "wechat-video-sfx.py"), "sfx", "--out-dir", sfxDir];
  if (mintElevenLabs) args.push("--mint-elevenlabs");
  await run("python3", args);
  return sfxDir;
}

/** Generates clean warm Rhodes/celesta/marimba offline underscore stems when GPU ACE-Step 1.5 is not available. */
async function ensureOfflineBgm(
  outDir: string,
  seconds: number,
  bpm: number,
  seed: number,
  withEgg: boolean,
  mood: "default" | "morning_observatory" = "default",
): Promise<{ mainPath: string; eggPath?: string; bpm: number; mood: string }> {
  const bgmDir = path.join(outDir, "bgm-offline");
  const args = [
    path.join(HERE, "wechat-video-sfx.py"), "bgm",
    "--out-dir", bgmDir,
    "--seconds", String(Math.ceil(seconds + 4)),
    "--bpm", String(bpm),
    "--seed", String(seed),
    "--mood", mood,
  ];
  if (withEgg) args.push("--with-egg");
  const { stdout } = await run("python3", args);
  const parsed = JSON.parse(stdout.trim()) as { mainPath: string; eggPath?: string; bpm: number; mood?: string };
  return { ...parsed, mood: parsed.mood ?? mood };
}

/** Legacy v1 -> v2 on-the-fly adapter so the CLI still works if pointed at an un-upgraded server response. */
function adaptLegacyV1Spec(raw: Record<string, unknown>): WechatVideoRenderSpec {
  const date = String(raw.date ?? calendarDate(Date.now(), "Asia/Shanghai"));
  const segments = (raw.segments as Array<{ key: string; number: number; section: string; sourceName: string; title: string; narration: string; points?: string[]; hasImage?: boolean }>) ?? [];
  const egg = raw.egg as { key: string; section: string; sourceName: string; title: string; narration: string; hasImage?: boolean } | null | undefined;
  const [lead, ...briefs] = segments;
  const beats: StoryboardBeat[] = [];
  const mkBeat = (partial: Partial<StoryboardBeat> & Pick<StoryboardBeat, "id" | "section" | "type" | "kicker" | "narrationDisplay">): StoryboardBeat => ({
    entryKey: null,
    colorMood: "brand_default",
    narrationSpoken: partial.narrationDisplay,
    pronunciationHints: [],
    highlightKeywords: [],
    delivery: { emotion: "analytical", pace: "medium", pauseBeforeMs: 220, pauseAfterMs: 280 },
    sfxCue: "whoosh",
    bgmSection: "bed_analytical",
    visualIntent: { kind: "procedural", fallbackGraphic: "entity_badge_matrix" },
    ...partial,
  });

  if (raw.opening) {
    beats.push(mkBeat({
      id: "hook",
      section: "hook",
      type: "cold_open_hook",
      entryKey: lead?.key ?? null,
      kicker: "今日头条",
      headline: lead?.title.slice(0, 18) ?? "AI 早报",
      colorMood: "heat_alert",
      narrationDisplay: String(raw.opening),
      delivery: { emotion: "hook_punch", pace: "fast", pauseBeforeMs: 150, pauseAfterMs: 280 },
      sfxCue: "impact",
      bgmSection: "intro_sting",
      visualIntent: { kind: "editorial_art", prompt: lead?.title ?? "futuristic AI signal core", fallbackGraphic: "stat_poster" },
    }));
  }
  if (lead) {
    beats.push(mkBeat({
      id: "lead-1",
      section: "lead",
      type: "hero_visual",
      entryKey: lead.key,
      kicker: lead.section,
      roleLabel: "头条",
      headline: lead.title.slice(0, 26),
      narrationDisplay: lead.narration,
      bullets: lead.points?.slice(0, 3),
      delivery: { emotion: "authoritative", pace: "medium", pauseBeforeMs: 200, pauseAfterMs: 320 },
      sfxCue: "whoosh",
      bgmSection: "bed_analytical",
      visualIntent: { kind: lead.hasImage ? "source_screenshot" : "editorial_art", prompt: lead.title, fallbackGraphic: "quote_frame" },
    }));
  }
  briefs.forEach((b, idx) => {
    beats.push(mkBeat({
      id: `rapid-${idx + 1}`,
      section: "rapid",
      type: "rapid_card",
      entryKey: b.key,
      kicker: b.section,
      roleLabel: `快讯 · ${String(idx + 1).padStart(2, "0")}/${String(briefs.length).padStart(2, "0")}`,
      headline: b.title.slice(0, 24),
      narrationDisplay: b.narration,
      delivery: { emotion: "urgent_brisk", pace: "fast", pauseBeforeMs: 140, pauseAfterMs: 220 },
      sfxCue: "rapid_tick",
      bgmSection: "bed_driving",
      visualIntent: { kind: b.hasImage ? "source_screenshot" : "procedural", fallbackGraphic: "entity_badge_matrix" },
    }));
  });
  if (egg) {
    beats.push(mkBeat({
      id: "egg-1",
      section: "egg",
      type: "egg_punchline",
      entryKey: egg.key,
      kicker: "彩蛋",
      roleLabel: "今日彩蛋",
      headline: egg.title.slice(0, 22),
      colorMood: "wry_contrast",
      narrationDisplay: egg.narration,
      delivery: { emotion: "deadpan_wry", pace: "measured", pauseBeforeMs: 350, pauseAfterMs: 360 },
      sfxCue: "egg_stamp",
      bgmSection: "drop_comedy",
      visualIntent: { kind: egg.hasImage ? "source_screenshot" : "editorial_art", prompt: egg.title, fallbackGraphic: "quote_frame" },
    }));
  }
  if (raw.closing) {
    beats.push(mkBeat({
      id: "cta",
      section: "closing",
      type: "closing_cta",
      kicker: "今日一问",
      narrationDisplay: String(raw.closing),
      delivery: { emotion: "warm_cta", pace: "medium", pauseBeforeMs: 220, pauseAfterMs: 1100 },
      sfxCue: "closing_chime",
      bgmSection: "outro_swell",
      cta: { question: "今天哪条 AI 动态最让你意外？", siteLabel: String(raw.site ?? "e-acc.ai"), footerNote: "完整早报见视频下方 · 每天 08:00 更新" },
      visualIntent: { kind: "procedural", fallbackGraphic: "quote_frame" },
    }));
  }

  return {
    schemaVersion: 2,
    date,
    issueNumber: Number(raw.issueNumber ?? 1),
    theme: (raw.theme as WechatVideoRenderSpec["theme"]) ?? "amber",
    site: String(raw.site ?? "e-acc.ai"),
    archetype: "headline_deep_dive",
    episodeThesis: lead?.title ?? "",
    targetDurationSec: 75,
    bgmProfile: { genre: "modern_tech_pulse", bpm: 110, moodArc: "urgent_hook -> focused_analysis -> brisk_hits -> warm_resolve" },
    cover: {
      eyebrow: `第 ${Number(raw.issueNumber ?? 1)} 期 · AI 早报`,
      hookHeadline: (lead?.title ?? "AI 早报").slice(0, 16),
      teaserStrip: `1 深度拆解 + ${briefs.length} 条快讯`,
      entryKey: lead?.key ?? null,
      artPrompt: lead?.title,
    },
    stories: segments.map((s, k) => ({
      key: s.key,
      role: k === 0 ? "lead" : "rapid_hit",
      title: s.title,
      section: s.section,
      sourceName: s.sourceName,
      firstParty: false,
      otherSources: 0,
      hotRank: null,
      heat: null,
      trend: null,
      sourceUrl: null,
      sourceIconUrl: null,
      hasIllustration: Boolean(s.hasImage),
      illustrationOrigin: null,
      illustrationCredit: null,
      sourceMedia: [],
    })),
    beats,
    publishing: {
      debateQuestion: "今天哪条 AI 动态最让你意外？",
      pinnedComment: `完整早报与原文出处：https://${String(raw.site ?? "e-acc.ai")}`,
      hashtags: ["#AI早报", "#人工智能", "#科技新闻"],
      caption: String(raw.caption ?? ""),
    },
    meta: {
      curationDecisions: [],
      qualityReport: {
        overallScore: 70,
        dimensions: { hookStrength: 14, insightDensity: 16, audioNaturalness: 14, visualVariety: 10, factGrounding: 16 },
        hardViolations: [],
        warnings: ["由旧版 v1 脚本自动适配为 v2 分镜渲染。"],
        repairedBeats: [],
        estimatedDurationSec: 70,
      },
      promptVersions: { plan: "v1-adapter", storyboard: "v1-adapter" },
      receiptIds: [],
    },
  };
}

/** Normalizes every beat's narrationSpoken + pronunciationHints deterministically using industry/tts-lexicon.json. */
function normalizeSpecPhonetics(spec: WechatVideoRenderSpec): WechatVideoRenderSpec {
  const lexicon = loadTtsLexicon();
  const lexKeys = new Set(Object.keys(lexicon.terms).map((k) => k.toLowerCase()));
  return {
    ...spec,
    beats: spec.beats.map((b) => {
      // Keep storyboard hints for custom terms not in tts-lexicon.json; let industry/tts-lexicon.json govern canonical terms.
      const customHints = b.pronunciationHints.filter((h) => h.display && !lexKeys.has(h.display.toLowerCase()));
      const norm = normalizeForTts(b.narrationDisplay, customHints, { lexicon });
      return {
        ...b,
        narrationSpoken: norm.spokenText,
        pronunciationHints: norm.hints,
      };
    }),
  };
}

interface WorkerResultJson {
  date: string;
  gpu: { name: string | null; vramGb: number; tier: string };
  ttsEngine: string;
  voice: Record<string, {
    wavPath: string;
    durationSec: number;
    spokenUsed: string;
    wordsSpoken: Array<[string, number, number]>;
    asrHeard: string;
    asrWarnings: string[];
    beatF0Hz?: number | null;
    refF0Hz?: number | null;
    f0DeviationPct?: number | null;
    attempts: number;
    cached?: boolean;
  }>;
  art: Record<string, { src: string; width: number; height: number }>;
  broll: Record<string, { src: string }>;
  sourceImageMeta: Record<string, { width: number; height: number; aspectRatio: number; isDocumentOrChart: boolean }>;
  bgm: { mainPath?: string; eggPath?: string; bpm?: number; fallbackRequired?: boolean };
  timingsMs: Record<string, number>;
}

/** Builds job_manifest.json + job-in.tar.gz payload for Colab or SSH GPU worker execution. */
async function buildWorkerJobBundle(options: {
  spec: WechatVideoRenderSpec;
  workDir: string;
  voiceEngine: string;
  refAudioLocal: string | null;
  refText: string | null;
  tempo: number;
  sourceImages: Record<string, string>;
  skipVoice: boolean;
  skipVisuals: boolean;
  skipBroll: boolean;
  skipBgm: boolean;
}): Promise<{ bundleTar: string; manifestPath: string }> {
  const stageDir = path.join(options.workDir, "job-in");
  await rm(stageDir, { recursive: true, force: true });
  await mkdir(path.join(stageDir, "sources"), { recursive: true });
  await copyFile(path.join(HERE, "colab-media-worker.py"), path.join(stageDir, "colab-media-worker.py"));

  let refAudioInBundle: string | null = null;
  let refHash = "none";
  if (options.refAudioLocal && await existsNonEmpty(options.refAudioLocal, 2048)) {
    const bytes = await readFile(options.refAudioLocal);
    refHash = sha256(bytes);
    refAudioInBundle = "voice-ref.wav";
    await writeFile(path.join(stageDir, refAudioInBundle), bytes);
  }

  const sourceRel: Record<string, string> = {};
  for (const [k, absPath] of Object.entries(options.sourceImages)) {
    const fname = `${sha256(k)}${path.extname(absPath) || ".jpg"}`;
    await copyFile(absPath, path.join(stageDir, "sources", fname));
    sourceRel[k] = `sources/${fname}`;
  }

  const baseSeed = Number(options.spec.date.replaceAll("-", "")) || 20261207;
  const lexicon = loadTtsLexicon();

  const refTextHash = options.refText ? sha256(options.refText.trim()) : "none";
  const voiceBeats = options.skipVoice ? [] : options.spec.beats.map((b) => ({
    id: b.id,
    narrationDisplay: b.narrationDisplay,
    narrationSpoken: b.narrationSpoken,
    pronunciationHints: b.pronunciationHints,
    emotion: b.delivery.emotion,
    pace: b.delivery.pace,
    instructOverride: b.delivery.instructOverride,
    tempo: options.tempo,
    cacheKey: sha256(JSON.stringify({
      v: 3,
      mode: "speaker_locked_v3",
      engine: options.voiceEngine,
      refHash,
      refTextHash,
      spoken: b.narrationSpoken,
      emotion: b.delivery.emotion,
      pace: b.delivery.pace,
      tempo: options.tempo,
    })),
  }));

  // Respect strict GPU visual budgets: editorial_art <= 4 (incl. cover), broll_video <= 2.
  const artTasks: Array<{ id: string; prompt: string; beatType: string; width: number; height: number; seed: number; cacheKey: string }> = [];
  const brollTasks: Array<{ id: string; seedArtId: string; motionPrompt: string; seed: number; cacheKey: string }> = [];

  if (!options.skipVisuals) {
    if (options.spec.cover.artPrompt) {
      artTasks.push({
        id: "cover",
        prompt: options.spec.cover.artPrompt,
        beatType: "cover",
        width: 1024,
        height: 768,
        seed: baseSeed + 1,
        cacheKey: sha256(JSON.stringify({ theme: options.spec.theme, prompt: options.spec.cover.artPrompt, w: 1024, h: 768, seed: baseSeed + 1 })),
      });
    }
    for (const [idx, b] of options.spec.beats.entries()) {
      const wantBroll = !options.skipBroll && b.visualIntent.kind === "broll_video" && brollTasks.length < WECHAT_VIDEO_LIMITS.brollMax;
      const wantArt = (b.visualIntent.kind === "editorial_art" || wantBroll) && b.visualIntent.prompt && artTasks.length < WECHAT_VIDEO_LIMITS.editorialArtMax;
      if (!wantArt) continue;
      const w = wantBroll || b.type === "cold_open_hook" ? 768 : 1024;
      const h = wantBroll || b.type === "cold_open_hook" ? 1344 : 576;
      const artSeed = baseSeed + 10 + idx * 7;
      const artKey = sha256(JSON.stringify({ theme: options.spec.theme, type: b.type, prompt: b.visualIntent.prompt, w, h, seed: artSeed }));
      artTasks.push({ id: b.id, prompt: b.visualIntent.prompt!, beatType: b.type, width: w, height: h, seed: artSeed, cacheKey: artKey });
      if (wantBroll) {
        const motion = b.visualIntent.motionPrompt ?? "Subtle slow cinematic push-in, luminous amber dust drift, 24fps smooth editorial motion";
        brollTasks.push({
          id: b.id,
          seedArtId: b.id,
          motionPrompt: motion,
          seed: artSeed + 50,
          cacheKey: sha256(JSON.stringify({ artKey, motion })),
        });
      }
    }
  }

  const hasEgg = options.spec.beats.some((b) => b.bgmSection === "drop_comedy" || b.type === "egg_punchline");
  const bgmTask = options.skipBgm ? null : {
    genre: options.spec.bgmProfile.genre,
    bpm: options.spec.bgmProfile.bpm,
    durationSec: Math.max(60, options.spec.targetDurationSec + 10),
    withEgg: hasEgg,
    cacheKey: sha256(JSON.stringify({ date: options.spec.date, genre: options.spec.bgmProfile.genre, bpm: options.spec.bgmProfile.bpm, withEgg: hasEgg })),
  };

  const manifest = {
    date: options.spec.date,
    theme: options.spec.theme,
    ttsEngine: options.voiceEngine,
    refAudio: refAudioInBundle,
    refText: options.refText,
    tempo: options.tempo,
    seed: baseSeed,
    maxRetakes: 3,
    lexicon,
    voiceBeats,
    artTasks,
    brollTasks,
    sourceImages: sourceRel,
    bgmTask,
  };
  const manifestPath = path.join(stageDir, "job_manifest.json");
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf8");

  const bundleTar = path.join(options.workDir, "job-in.tar.gz");
  await run("tar", ["-C", stageDir, "-czf", bundleTar, "."]);
  await rm(stageDir, { recursive: true, force: true });
  return { bundleTar, manifestPath };
}

/** Terminates any named/orphan Colab session cleanly so failed provisions never burn CU silently. */
async function stopColabSessionSafe(colabBin: string, sessionName: string, configPath: string): Promise<void> {
  await run(colabBin, ["--config", configPath, "stop", "-s", sessionName]).catch(() => {});
  // Reconcile server-side orphans (per #15 safety finding when `colab new` times out!).
  try {
    const { stdout } = await run(colabBin, ["--config", configPath, "sessions"]);
    for (const line of stdout.split("\n")) {
      if (line.includes(sessionName) || line.includes("[?]")) {
        const m = line.match(/\b(m-s-[a-z0-9-]+)\b/i);
        if (m) await run(colabBin, ["--config", configPath, "stop", m[1]!]).catch(() => {});
      }
    }
  } catch {
    // ignore cleanup query failures
  }
}

/** Runs the unified GPU worker on Google Colab Pro+ via `colab` CLI (`--timeout 0`, resumable cache, orphan cleanup). */
async function runOnColab(options: {
  colabBin: string;
  gpuTier: string;
  keepWarm: boolean;
  bundleTar: string;
  extractDir: string;
}): Promise<WorkerResultJson> {
  const sessionName = options.keepWarm ? "eacc-video-warm" : `eacc-video-${Date.now().toString(36)}`;
  const configPath = path.join(CACHE_ROOT, options.keepWarm ? "colab-warm.json" : `colab-${sessionName}.json`);
  await mkdir(CACHE_ROOT, { recursive: true });

  const tiers = Array.from(new Set([options.gpuTier, "A100", "L4", "H100", "G4"]));
  let activeTier: string | null = null;

  // Reuse warm session if requested and alive.
  if (options.keepWarm) {
    const ping = await run(options.colabBin, ["--config", configPath, "exec", "-s", sessionName, "--timeout", "15", "-c", "print('WARM_OK')"]).catch(() => null);
    if (ping?.stdout.includes("WARM_OK")) {
      activeTier = options.gpuTier;
      console.log(`复用 Colab 热会话：${sessionName}`);
    }
  }

  const onSignal = () => {
    if (!options.keepWarm) {
      void stopColabSessionSafe(options.colabBin, sessionName, configPath).finally(() => process.exit(130));
    } else {
      process.exit(130);
    }
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    if (!activeTier) {
      let lastErr = "";
      for (const tier of tiers) {
        console.log(`尝试申请 Colab ${tier} GPU 会话（${sessionName}）…`);
        try {
          const newArgs = ["--config", configPath, "new", "-s", sessionName, "--gpu", tier];
          if (tier === "A100" || tier === "H100" || tier === "G4") newArgs.push("--high-mem");
          await run(options.colabBin, newArgs, {
            env: { ...process.env, COLAB_CLI_ASSIGN_RETRIES: "2", COLAB_CLI_RETRY_BACKOFF: "5" },
          });
          activeTier = tier;
          console.log(`Colab ${tier} GPU 已就绪`);
          break;
        } catch (err) {
          lastErr = String(err instanceof Error ? err.message : err);
          await stopColabSessionSafe(options.colabBin, sessionName, configPath);
        }
      }
      if (!activeTier) {
        throw new Error(
          `Colab GPU 分配失败（若出现 503，请先在浏览器打开 https://colab.research.google.com/ 激活 Pro+ GPU 协议）。详情：${lastErr.slice(0, 400)}`,
        );
      }
    }

    // Bootstrap dependencies once per Colab session (marker file `/content/.eacc_env_v2_ready`).
    console.log("检查 Colab GPU 依赖环境…");
    const bootstrapPy = [
      "import os, subprocess, sys",
      "marker = '/content/.eacc_env_v2_ready'",
      "if not os.path.exists(marker):",
      "    pkgs = ['soundfile', 'scipy', 'pillow', 'qwen-asr', 'voxcpm', 'qwen-tts', 'diffusers>=0.36.0', 'transformers>=4.51.0', 'accelerate', 'peft', 'safetensors', 'huggingface_hub']",
      "    cmd = ['uv', 'pip', 'install', '--system', '-q'] + pkgs",
      "    r = subprocess.run(cmd)",
      "    if r.returncode != 0:",
      "        subprocess.check_call([sys.executable, '-m', 'pip', 'install', '-q'] + pkgs)",
      "    open(marker, 'w').write('ok')",
      "print('BOOTSTRAP_OK')",
    ].join("\n");
    await run(options.colabBin, ["--config", configPath, "exec", "-s", sessionName, "--timeout", "0", "-c", bootstrapPy]);

    // Upload tiny payload (<5 MB), unpack, run worker streaming JSONL, download outputs.tar.gz (<40 MB).
    await run(options.colabBin, ["--config", configPath, "upload", "-s", sessionName, options.bundleTar, "/content/eacc-job-in.tar.gz"]);
    const runPy = [
      "import os, shutil, subprocess, sys, tarfile",
      "job = '/content/eacc-job'",
      "shutil.rmtree(job, ignore_errors=True)",
      "os.makedirs(job + '/in', exist_ok=True)",
      "os.makedirs(job + '/out', exist_ok=True)",
      "with tarfile.open('/content/eacc-job-in.tar.gz', 'r:gz') as tf: tf.extractall(job + '/in')",
      "cmd = [sys.executable, job + '/in/colab-media-worker.py', '--manifest', job + '/in/job_manifest.json', '--out-dir', job + '/out', '--cache-dir', '/content/eacc-cache', '--hf-home', '/content/hf-cache', '--archive-out', '/content/eacc-outputs.tar.gz']",
      "p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=sys.stderr, text=True)",
      "for line in p.stdout: print(line, end='', flush=True)",
      "rc = p.wait()",
      "if rc != 0: raise SystemExit(rc)",
    ].join("\n");

    await run(
      options.colabBin,
      ["--config", configPath, "exec", "-s", sessionName, "--timeout", "0", "-c", runPy],
      {
        onStdoutLine: (line) => {
          try {
            const ev = JSON.parse(line) as Record<string, unknown>;
            if (ev.stage === "tts") console.log(`  [Colab TTS] ${ev.beatId} (${ev.seconds}s${ev.cached ? ", 命中缓存" : ""})`);
            else if (ev.stage === "listen") console.log(`  [Colab QA]  ${ev.beatId} ok=${ev.ok} err=${ev.errorScore}`);
            else if (ev.stage === "art") console.log(`  [Colab Art] ${ev.id} (${ev.engine ?? "cached"}${ev.seconds ? `, ${ev.seconds}s` : ""})`);
            else if (ev.stage === "broll") console.log(`  [Colab I2V] ${ev.id} (${ev.engine ?? "cached"}${ev.seconds ? `, ${ev.seconds}s` : ""})`);
            else if (ev.stage === "bgm") console.log(`  [Colab BGM] ACE-Step (${ev.seconds ?? "cached"}s)`);
          } catch {
            // non-JSON output ignored
          }
        },
      },
    );

    const outTar = path.join(options.extractDir, "outputs.tar.gz");
    await mkdir(options.extractDir, { recursive: true });
    await run(options.colabBin, ["--config", configPath, "download", "-s", sessionName, "/content/eacc-outputs.tar.gz", outTar]);
    await run("tar", ["-C", options.extractDir, "-xzf", outTar]);
    await rm(outTar, { force: true });

    return JSON.parse(await readFile(path.join(options.extractDir, "worker-result.json"), "utf8")) as WorkerResultJson;
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    if (!options.keepWarm) {
      await stopColabSessionSafe(options.colabBin, sessionName, configPath);
      await rm(configPath, { force: true }).catch(() => {});
    }
  }
}

/**
 * Runs the unified GPU worker on an NVIDIA CUDA SSH host (e.g. `y15` RTX 4070 8 GB):
 * uploads only job-in.tar.gz to `/tmp/eacc-video-job-<id>`, executes `HF_HUB_OFFLINE=1` with
 * the host's pre-cached models (`~/voxcpm-env/bin/python`), downloads compact outputs.tar.gz back to Mac,
 * and cleans up remote temp files — ZERO `git pull` required on the remote host!
 */
async function runOnSshGpu(options: {
  host: string;
  sshPython: string;
  bundleTar: string;
  extractDir: string;
  offline: boolean;
}): Promise<WorkerResultJson> {
  const runId = `eacc-video-${Date.now().toString(36)}`;
  const remoteDir = `/tmp/${runId}`;
  console.log(`在 SSH GPU 主机 ${options.host} 上运行语音/对齐/质检（${options.sshPython}，HF_HUB_OFFLINE=${options.offline ? "1" : "0"}）…`);

  await run("ssh", ["-x", options.host, `mkdir -p ${remoteDir}/in ${remoteDir}/out`]);
  try {
    await run("scp", ["-q", options.bundleTar, `${options.host}:${remoteDir}/job-in.tar.gz`]);
    const remoteCmd = [
      `set -euo pipefail`,
      `tar -C ${remoteDir}/in -xzf ${remoteDir}/job-in.tar.gz`,
      `export HF_HUB_OFFLINE=${options.offline ? "1" : "0"}`,
      `${options.sshPython} ${remoteDir}/in/colab-media-worker.py` +
        ` --manifest ${remoteDir}/in/job_manifest.json` +
        ` --out-dir ${remoteDir}/out` +
        ` --cache-dir ~/.cache/e-acc-video-gpu` +
        ` --archive-out ${remoteDir}/outputs.tar.gz`,
    ].join(" && ");

    await run("ssh", ["-x", options.host, `bash -lc ${JSON.stringify(remoteCmd)}`], {
      onStdoutLine: (line) => {
        try {
          const ev = JSON.parse(line) as Record<string, unknown>;
          if (ev.stage === "init") {
            const g = ev.gpu as { name?: string; vramGb?: number } | undefined;
            console.log(`  [${options.host}] GPU=${g?.name ?? "unknown"} (${g?.vramGb ?? 0} GB)`);
          } else if (ev.stage === "ref_voice") {
            console.log(`  [${options.host} Ref] ${ev.refAudio} (F0=${ev.refF0Hz} Hz, ultimateClone=${ev.hasRefText})`);
          } else if (ev.stage === "tts") {
            console.log(`  [${options.host} TTS] ${ev.beatId} attempt=${ev.attempt ?? 0} (${ev.seconds}s${ev.cached ? ", 命中缓存" : ""})`);
          } else if (ev.stage === "listen") {
            const f0Str = ev.f0Hz ? ` F0=${ev.f0Hz}Hz(Δ${ev.f0DevPct ?? 0}%)` : "";
            console.log(`  [${options.host} QA]  ${ev.beatId} attempt=${ev.attempt ?? 0} ok=${ev.ok} err=${ev.errorScore}${f0Str}`);
          } else if (ev.stage === "art") {
            console.log(`  [${options.host} Art] ${ev.id} (${ev.seconds ?? "cached"}s)`);
          }
        } catch {
          // ignore
        }
      },
    });

    await mkdir(options.extractDir, { recursive: true });
    const outTar = path.join(options.extractDir, "outputs.tar.gz");
    await run("scp", ["-q", `${options.host}:${remoteDir}/outputs.tar.gz`, outTar]);
    await run("tar", ["-C", options.extractDir, "-xzf", outTar]);
    await rm(outTar, { force: true });
    return JSON.parse(await readFile(path.join(options.extractDir, "worker-result.json"), "utf8")) as WorkerResultJson;
  } finally {
    await run("ssh", ["-x", options.host, `rm -rf ${remoteDir}`]).catch(() => {});
  }
}

/** Loads optional pre-generated visuals from `--assets-dir` (`cover.jpg/png`, `<beatId>.jpg/png/mp4`). */
async function scanAssetsDir(dir: string | undefined): Promise<{ cover?: string; beats: Record<string, { kind: "video" | "image"; file: string }> }> {
  if (!dir) return { beats: {} };
  const abs = expand(dir);
  const files = await readdir(abs).catch(() => [] as string[]);
  let cover: string | undefined;
  const beats: Record<string, { kind: "video" | "image"; file: string }> = {};
  for (const f of files) {
    const ext = path.extname(f).toLowerCase();
    const stem = path.basename(f, ext);
    const full = path.join(abs, f);
    if (stem === "cover" && [".jpg", ".jpeg", ".png", ".webp"].includes(ext)) {
      cover = full;
    } else if ([".mp4", ".mov", ".webm"].includes(ext)) {
      beats[stem] = { kind: "video", file: full };
    } else if ([".jpg", ".jpeg", ".png", ".webp"].includes(ext) && !beats[stem]) {
      beats[stem] = { kind: "image", file: full };
    }
  }
  return { cover, beats };
}

/**
 * Copies the local broadcast font files into a HyperFrames project folder.
 * For `editorial_plate` Chinese Bold Serif: bundles an explicit `--serif-font` or cached
 * `~/.cache/e-acc-video/fonts/NotoSerifSC-Bold.{woff2,ttf,otf}` when present; on macOS, omitting
 * `serifBold` lets Chrome render native system `Songti SC` (700/900) offline with zero disk overhead.
 */
async function copyBroadcastFonts(targetProjectDir: string, customSerifPath?: string | null): Promise<CompositionFonts> {
  const fontsDir = path.join(targetProjectDir, "fonts");
  await mkdir(fontsDir, { recursive: true });
  await copyFile(path.join(REPO_ROOT, "assets/og-fonts/noto-sans-sc-400.ttf"), path.join(fontsDir, "noto-sans-sc-400.ttf"));
  await copyFile(path.join(REPO_ROOT, "assets/og-fonts/noto-sans-sc-700.ttf"), path.join(fontsDir, "noto-sans-sc-700.ttf"));
  const serifSrc = path.join(REPO_ROOT, "apps/web/public/media/fonts/InstrumentSerif-Italic.woff2");
  const numSrc = path.join(REPO_ROOT, "apps/web/public/media/fonts/BigShouldersDisplay-800-numerals.woff2");
  const fonts: CompositionFonts = {
    sans400: "fonts/noto-sans-sc-400.ttf",
    sans700: "fonts/noto-sans-sc-700.ttf",
  };
  if (await existsNonEmpty(serifSrc)) {
    await copyFile(serifSrc, path.join(fontsDir, "InstrumentSerif-Italic.woff2"));
    fonts.displaySerif = "fonts/InstrumentSerif-Italic.woff2";
  }
  if (await existsNonEmpty(numSrc)) {
    await copyFile(numSrc, path.join(fontsDir, "BigShouldersDisplay-800-numerals.woff2"));
    fonts.displayNumerals = "fonts/BigShouldersDisplay-800-numerals.woff2";
  }
  const serifCandidates = [
    ...(customSerifPath ? [expand(customSerifPath)] : []),
    path.join(CACHE_ROOT, "fonts", "NotoSerifSC-Bold.woff2"),
    path.join(CACHE_ROOT, "fonts", "NotoSerifSC-Bold.ttf"),
    path.join(CACHE_ROOT, "fonts", "NotoSerifSC-Bold.otf"),
  ];
  for (const cand of serifCandidates) {
    if (await existsNonEmpty(cand, 10_000)) {
      const fname = `editorial-serif-bold${path.extname(cand) || ".ttf"}`;
      await copyFile(cand, path.join(fontsDir, fname));
      fonts.serifBold = `fonts/${fname}`;
      break;
    }
  }
  return fonts;
}

/** Runs HyperFrames render with Apple Silicon GPU/fast-capture acceleration and clean software fallback. */
async function renderHyperframes(projectDir: string, outPath: string, extraArgs: string[]): Promise<void> {
  const env = { ...process.env, HYPERFRAMES_NO_TELEMETRY: "1" };
  const accelArgs = process.platform === "darwin" ? ["--gpu", "--experimental-fast-capture", "-w", "auto"] : ["-w", "auto"];
  try {
    await run("npx", ["-y", HYPERFRAMES, "render", projectDir, "-o", outPath, ...accelArgs, ...extraArgs, "--quiet"], { env });
  } catch {
    console.log("  HyperFrames 硬件加速回退到标准软件渲染…");
    await run("npx", ["-y", HYPERFRAMES, "render", projectDir, "-o", outPath, ...extraArgs, "--quiet"], { env });
  }
}

async function main(): Promise<void> {
  const t0 = Date.now();
  const dateArg = process.argv.slice(2).find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a));
  const specPathArg = arg("--spec");
  const base = (arg("--base") ?? process.env.WECHAT_VIDEO_BASE_URL ?? SITE.defaultUrl).replace(/\/+$/, "");
  const token = process.env.WECHAT_VIDEO_TOKEN;
  const backendPref = (arg("--backend") ?? process.env.WECHAT_VIDEO_BACKEND ?? "auto").toLowerCase();
  const colabBin = process.env.COLAB_BIN ?? "colab";
  const gpuTier = (arg("--gpu") ?? process.env.COLAB_GPU ?? "A100").toUpperCase();
  const keepWarm = hasFlag("--keep-warm");
  const sshHost = arg("--ssh-host") ?? arg("--on") ?? process.env.WECHAT_VIDEO_HOST ?? null;
  const sshPython = process.env.WECHAT_VIDEO_SSH_PYTHON ?? "~/voxcpm-env/bin/python";
  const voiceEnginePref = (arg("--voice-engine") ?? process.env.VOICE_ENGINE ?? "auto").toLowerCase();
  const refAudioArg = arg("--ref-audio") ?? process.env.VOICE_REF_AUDIO;
  const refAudioLocal = refAudioArg ? expand(refAudioArg) : null;
  const refText = arg("--ref-text") ?? process.env.VOICE_REF_TEXT ?? null;
  const tempo = Number(arg("--tempo") ?? process.env.VOICE_TEMPO) || 1.0;
  const fps = Number(arg("--fps")) === 60 ? 60 : 30;
  const noBroll = hasFlag("--no-broll");
  const mintSfx = hasFlag("--mint-sfx");
  const assetsDirArg = arg("--assets-dir");
  const styleArg = arg("--style")?.trim().toLowerCase();
  const plateArg = arg("--plate");
  const serifFontArg = arg("--serif-font") ?? null;
  const formats = parseFormats(arg("--formats") ?? process.env.WECHAT_VIDEO_FORMATS);
  // Default 1.00: let neural TTS control natural speed natively (avoid FFmpeg WSOLA atempo robotic artifacts!).
  const speechTempoRaw = Number(arg("--speech-tempo") ?? process.env.WECHAT_VIDEO_SPEECH_TEMPO ?? 1.0);
  const speechTempo = Math.min(1.3, Math.max(1.0, Number.isFinite(speechTempoRaw) ? speechTempoRaw : 1.0));
  const trimSilence = process.env.WECHAT_VIDEO_TRIM_SILENCE !== "false" && !hasFlag("--no-trim-silence");

  // 1. Load Storyboard Spec (either local JSON via --spec or authenticated live API).
  let rawSpec: unknown;
  if (specPathArg) {
    const absSpec = expand(specPathArg);
    console.log(`读取本地分镜：${absSpec}`);
    rawSpec = JSON.parse(await readFile(absSpec, "utf8"));
  } else {
    const date = dateArg ?? calendarDate(Date.now(), process.env.REPORT_TIME_ZONE ?? "Asia/Shanghai");
    if (!token) fail("没有 WECHAT_VIDEO_TOKEN（写进 .env）且未提供 --spec <path.json>。");
    console.log(`读取 ${date} 的视频分镜（${base}）`);
    const res = await fetch(`${base}/api/wechat-video/${date}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 401) fail(`${base} 不认这个 WECHAT_VIDEO_TOKEN。`);
    if (!res.ok) fail(`${res.status} ${await res.text()}`);
    rawSpec = await res.json();
  }

  let spec: WechatVideoRenderSpec = isStoryboardV2(rawSpec)
    ? (rawSpec as WechatVideoRenderSpec)
    : adaptLegacyV1Spec(rawSpec as Record<string, unknown>);
  if (!spec.beats.length) fail("分镜里没有任何节拍（beats）。");
  spec = normalizeSpecPhonetics(spec);

  const date = spec.date || dateArg || calendarDate(Date.now(), "Asia/Shanghai");
  const out = expand(arg("--out") ?? path.join("~/Movies/e-acc-daily", date));
  const workDir = path.join(out, "_work");
  const projectDir = path.join(out, "_composition");
  const coverProjectDir = path.join(out, "_cover_composition");
  await rm(workDir, { recursive: true, force: true });
  await rm(projectDir, { recursive: true, force: true });
  await rm(coverProjectDir, { recursive: true, force: true });
  await mkdir(workDir, { recursive: true });
  await mkdir(path.join(projectDir, "media"), { recursive: true });
  await mkdir(path.join(coverProjectDir, "media"), { recursive: true });

  // 2. Download any existing verified illustrations or proxied source images (when running against live API).
  const downloadedSources: Record<string, string> = {};
  if (!specPathArg && token) {
    const srcDir = path.join(workDir, "downloaded-sources");
    await mkdir(srcDir, { recursive: true });
    for (const story of spec.stories) {
      if (downloadedSources[story.key]) continue;
      const endpoint = story.hasIllustration
        ? `${base}/api/wechat-video/${date}/illustration.jpg?entry=${encodeURIComponent(story.key)}`
        : story.sourceMedia.length
          ? `${base}/api/wechat-video/${date}/source-image?entry=${encodeURIComponent(story.key)}&index=0`
          : null;
      if (!endpoint) continue;
      const img = await fetch(endpoint, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(20_000),
      }).catch(() => null);
      if (!img?.ok) continue;
      const ct = img.headers.get("content-type") ?? "";
      const ext = ct.includes("png") ? ".png" : ct.includes("webp") ? ".webp" : ".jpg";
      const target = path.join(srcDir, `${sha256(story.key)}${ext}`);
      await writeFile(target, Buffer.from(await img.arrayBuffer()));
      downloadedSources[story.key] = target;
    }
  }

  // Scan optional injected local assets (--assets-dir).
  const injected = await scanAssetsDir(assetsDirArg);

  // 3. Ensure broadcast Micro-SFX kit (8 cues) & offline GSAP cache.
  const [sfxDir, localGsapPath] = await Promise.all([ensureSfxKit(mintSfx), ensureLocalGsap()]);

  // 4. Execute Media Backend (Colab GPU -> SSH CUDA e.g. y15 -> Hybrid ElevenLabs).
  let resolvedBackend: MediaExecutionResult["backend"] = "api-hybrid";
  let gpuName: string | null = null;
  let usedTtsEngine: MediaExecutionResult["ttsEngine"] = "voxcpm2-ctrl";
  let workerOut: WorkerResultJson | null = null;
  const workerExtractDir = path.join(workDir, "worker-out");
  const beatVoiceMap = new Map<string, { wavPath: string; durationSec: number; wordsSpoken: Array<[string, number, number]>; asrHeard: string; asrWarnings: string[]; beatF0Hz?: number | null; refF0Hz?: number | null; f0DeviationPct?: number | null; attempts: number }>();

  const explicitGpu = Boolean(arg("--gpu") || process.env.COLAB_GPU);
  const explicitSsh = Boolean(arg("--ssh-host") || arg("--on"));
  const hasHybridKey = Boolean(
    (process.env.VOLCENGINE_ARK_API_KEY ?? "").trim()
    || (process.env.VOLCENGINE_TTS_API_KEY ?? "").trim()
    || ((process.env.VOLCENGINE_TTS_APP_ID ?? "").trim() && (process.env.VOLCENGINE_TTS_ACCESS_KEY ?? "").trim())
    || (process.env.MINIMAX_API_KEY ?? "").trim()
    || (process.env.ELEVENLABS_API_KEY ?? "").trim(),
  );
  const preferHybridAuto = backendPref === "auto" && hasHybridKey && !explicitGpu && !explicitSsh && (voiceEnginePref === "auto" || voiceEnginePref === "elevenlabs" || voiceEnginePref === "volcengine" || voiceEnginePref === "minimax" || voiceEnginePref === "ark-seed-audio");
  const tryColab = backendPref === "colab" || (backendPref === "auto" && !preferHybridAuto && !["elevenlabs", "volcengine", "minimax", "ark-seed-audio"].includes(voiceEnginePref));
  const trySsh = backendPref === "ssh" || (backendPref === "auto" && !preferHybridAuto && Boolean(sshHost));

  if (tryColab) {
    try {
      const { bundleTar } = await buildWorkerJobBundle({
        spec, workDir, voiceEngine: voiceEnginePref, refAudioLocal, refText, tempo,
        sourceImages: downloadedSources, skipVoice: false, skipVisuals: false, skipBroll: noBroll, skipBgm: false,
      });
      workerOut = await runOnColab({ colabBin, gpuTier, keepWarm, bundleTar, extractDir: workerExtractDir });
      resolvedBackend = "colab";
      gpuName = workerOut.gpu.name;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (backendPref === "colab") fail(msg);
      console.warn(`⚠️  Colab GPU 暂不可用，自动回退：${msg.slice(0, 220)}`);
    }
  }

  if (!workerOut && trySsh && sshHost) {
    try {
      // On 8 GB SSH hosts (like y15 4070 with 0.4 MB/s HF speed), run offline TTS + ForcedAligner + ASR cleanly!
      const { bundleTar } = await buildWorkerJobBundle({
        spec,
        workDir,
        voiceEngine: voiceEnginePref === "auto" ? "voxcpm2-ctrl" : voiceEnginePref,
        refAudioLocal,
        refText,
        tempo,
        sourceImages: downloadedSources,
        skipVoice: voiceEnginePref === "elevenlabs",
        skipVisuals: true,
        skipBroll: true,
        skipBgm: true,
      });
      workerOut = await runOnSshGpu({ host: sshHost, sshPython, bundleTar, extractDir: workerExtractDir, offline: true });
      resolvedBackend = "ssh";
      gpuName = workerOut.gpu.name;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (backendPref === "ssh") fail(msg);
      console.warn(`⚠️  SSH GPU 主机 (${sshHost}) 不可用，自动回退 hybrid：${msg.slice(0, 220)}`);
    }
  }

  if (workerOut && Object.keys(workerOut.voice).length > 0) {
    usedTtsEngine = (workerOut.ttsEngine as MediaExecutionResult["ttsEngine"]) ?? "voxcpm2-ctrl";
    for (const b of spec.beats) {
      const v = workerOut.voice[b.id];
      if (!v) fail(`GPU worker 缺少节拍 ${b.id} 的配音结果。`);
      beatVoiceMap.set(b.id, {
        wavPath: path.join(workerExtractDir, v.wavPath),
        durationSec: v.durationSec,
        wordsSpoken: v.wordsSpoken,
        asrHeard: v.asrHeard,
        asrWarnings: v.asrWarnings,
        beatF0Hz: v.beatF0Hz,
        refF0Hz: v.refF0Hz,
        f0DeviationPct: v.f0DeviationPct,
        attempts: v.attempts,
      });
    }
  } else {
    // Hybrid / Zero-GPU Voice: auto-prefers native Chinese SOTA (Ark Seed Audio 1.5 -> Volcengine Seed-TTS 2.0 -> MiniMax Speech-2.8-HD -> ElevenLabs eleven_v3).
    const ttsProvider =
      voiceEnginePref === "ark-seed-audio" ? "ark-seed-audio"
        : voiceEnginePref === "volcengine" ? "volcengine"
          : voiceEnginePref === "minimax" ? "minimax"
            : voiceEnginePref === "elevenlabs" ? "elevenlabs"
              : resolveHybridTtsProvider();

    const beatInputs = spec.beats.map((b) => ({
      id: b.id,
      narrationDisplay: b.narrationDisplay,
      narrationSpoken: b.narrationSpoken,
      pronunciationHints: b.pronunciationHints,
      emotion: b.delivery.emotion,
      pace: b.delivery.pace,
    }));

    if (ttsProvider === "ark-seed-audio") {
      console.log("配音：火山方舟 Seed Audio 1.5（doubao-seed-audio-1-5-261128 原生中文韵律 + 参考音色克隆）");
      const aOut = await synthesizeWithArkSeedAudio({
        beats: beatInputs,
        outDir: workDir,
        refAudioPath: refAudioLocal,
        onProgress: (bid, sec, cached) => console.log(`  [Seed Audio 1.5] ${bid} (${sec.toFixed(2)}s${cached ? ", 命中缓存" : ""})`),
      });
      resolvedBackend = workerOut ? resolvedBackend : "api-hybrid";
      usedTtsEngine = "ark-seed-audio";
      for (const b of spec.beats) {
        const v = aOut.beats[b.id]!;
        const beatWarnings = v.durationSec < 0.4 ? [`音频时长异常偏短（${v.durationSec.toFixed(2)}s）`] : [];
        beatVoiceMap.set(b.id, {
          wavPath: v.wavPath,
          durationSec: v.durationSec,
          wordsSpoken: v.wordsSpoken,
          asrHeard: "(Direct HTTP TTS alignment)",
          asrWarnings: beatWarnings,
          attempts: 1,
        });
      }
    } else if (ttsProvider === "volcengine") {
      console.log("配音：火山引擎豆包语音 Seed-TTS 2.0（原生中文韵律 + context_texts 语气控制）");
      const vOut = await synthesizeWithVolcengine({
        beats: beatInputs,
        outDir: workDir,
        tempo,
        onProgress: (bid, sec, cached) => console.log(`  [Seed-TTS 2.0] ${bid} (${sec.toFixed(2)}s${cached ? ", 命中缓存" : ""})`),
      });
      resolvedBackend = workerOut ? resolvedBackend : "api-hybrid";
      usedTtsEngine = "volcengine-seed-tts";
      for (const b of spec.beats) {
        const v = vOut.beats[b.id]!;
        const beatWarnings = v.durationSec < 0.4 ? [`音频时长异常偏短（${v.durationSec.toFixed(2)}s）`] : [];
        beatVoiceMap.set(b.id, {
          wavPath: v.wavPath,
          durationSec: v.durationSec,
          wordsSpoken: v.wordsSpoken,
          asrHeard: "(Direct HTTP TTS alignment)",
          asrWarnings: beatWarnings,
          attempts: 1,
        });
      }
    } else if (ttsProvider === "minimax") {
      console.log("配音：MiniMax Speech-2.8-HD（原生中文韵律 + 词级时间戳）");
      const mOut = await synthesizeWithMiniMax({
        beats: beatInputs,
        outDir: workDir,
        tempo,
        onProgress: (bid, sec, cached) => console.log(`  [MiniMax] ${bid} (${sec.toFixed(2)}s${cached ? ", 命中缓存" : ""})`),
      });
      resolvedBackend = workerOut ? resolvedBackend : "api-hybrid";
      usedTtsEngine = "minimax-speech";
      for (const b of spec.beats) {
        const v = mOut.beats[b.id]!;
        const beatWarnings = v.durationSec < 0.4 ? [`音频时长异常偏短（${v.durationSec.toFixed(2)}s）`] : [];
        beatVoiceMap.set(b.id, {
          wavPath: v.wavPath,
          durationSec: v.durationSec,
          wordsSpoken: v.wordsSpoken,
          asrHeard: "(Direct HTTP TTS alignment)",
          asrWarnings: beatWarnings,
          attempts: 1,
        });
      }
    } else {
      console.log("配音：ElevenLabs eleven_v3（Creator API + 上下文韵律连贯 + W3C PLS 发音词典）");
      const elOut = await synthesizeWithElevenLabs({
        beats: beatInputs,
        outDir: workDir,
        refAudioPath: refAudioLocal,
        tempo,
        onProgress: (bid, sec, cached) => console.log(`  [ElevenLabs] ${bid} (${sec.toFixed(2)}s${cached ? ", 命中缓存" : ""})`),
      });
      resolvedBackend = workerOut ? resolvedBackend : "api-hybrid";
      usedTtsEngine = "elevenlabs";
      for (const b of spec.beats) {
        const v = elOut.beats[b.id]!;
        const beatWarnings = v.durationSec < 0.4 ? [`音频时长异常偏短（${v.durationSec.toFixed(2)}s）`] : [];
        beatVoiceMap.set(b.id, {
          wavPath: v.wavPath,
          durationSec: v.durationSec,
          wordsSpoken: v.wordsSpoken,
          asrHeard: "(ElevenLabs direct alignment)",
          asrWarnings: beatWarnings,
          attempts: 1,
        });
      }
    }
  }

  // 4b. Broadcast cadence: compress breaths/long pauses + crisp speech tempo (pure Node PCM + FFmpeg atempo).
  // VOICE_TEMPO may already have sped up synthesis (ElevenLabs speed / worker tempo), so only apply the remainder.
  const postTempo = Math.min(1.3, Math.max(1.0, speechTempo / Math.max(1.0, tempo)));
  let silenceTrimmedSec = 0;
  let rawVoiceSec = 0;
  let tightVoiceSec = 0;
  if (trimSilence || postTempo !== 1) {
    const tightDir = path.join(workDir, "voice-tight");
    await mkdir(tightDir, { recursive: true });
    for (const b of spec.beats) {
      const v = beatVoiceMap.get(b.id)!;
      try {
        const tight = await tightenBeatVoice({
          inWav: v.wavPath,
          outWav: path.join(tightDir, `${b.id}.wav`),
          words: v.wordsSpoken,
          tempo: postTempo,
          trimSilence,
        });
        rawVoiceSec += v.durationSec;
        tightVoiceSec += tight.durationSec;
        silenceTrimmedSec += tight.removedSilenceSec;
        beatVoiceMap.set(b.id, { ...v, wavPath: tight.wavPath, durationSec: tight.durationSec, wordsSpoken: tight.words });
      } catch (err) {
        console.warn(`  ⚠️ 节拍 ${b.id} 节奏收紧失败，保留原始配音：${err instanceof Error ? err.message.slice(0, 160) : String(err)}`);
        rawVoiceSec += v.durationSec;
        tightVoiceSec += v.durationSec;
      }
    }
    console.log(
      `节奏收紧：去除冗长气口 ${silenceTrimmedSec.toFixed(2)}s，语速 ×${postTempo.toFixed(2)}（人声 ${rawVoiceSec.toFixed(1)}s → ${tightVoiceSec.toFixed(1)}s）`,
    );
  }

  // 5. Compute Exact Frame-Accurate Timeline (`VideoCutTiming`) & Word-Safe Subtitles.
  const beatTimings: BeatTiming[] = [];
  const subtitleClips: SubtitleClip[] = [];
  const bgmSpans: BgmSectionSpan[] = [];
  const sfxEvents: SfxEvent[] = [];
  const qaReport: string[] = (spec.meta?.qualityReport?.hardViolations ?? []).map((issue) => `分镜待修正：${issue}`);
  const alignmentRatios: number[] = [];
  let cursor = 0;

  for (let i = 0; i < spec.beats.length; i++) {
    const b = spec.beats[i]!;
    const v = beatVoiceMap.get(b.id)!;
    const preSec = Math.max(i === 0 ? 0.14 : 0.12, (b.delivery.pauseBeforeMs ?? 200) / 1000);
    const postSec = Math.max(i === spec.beats.length - 1 ? 1.4 : 0.22, (b.delivery.pauseAfterMs ?? 280) / 1000);
    const start = cursor;
    const audioStart = start + preSec;
    const audioEnd = audioStart + v.durationSec;
    const end = audioEnd + postSec;
    beatTimings.push({ beatId: b.id, start, end, audioStart, audioEnd });

    const prevSpan = bgmSpans.at(-1);
    if (prevSpan && prevSpan.section === b.bgmSection) prevSpan.endSec = end;
    else bgmSpans.push({ section: b.bgmSection, startSec: start, endSec: end });

    if (b.sfxCue && b.sfxCue !== "none") {
      const offset = b.sfxCue === "impact" ? 0.04 : b.sfxCue === "whoosh" ? -0.10 : b.sfxCue === "rapid_tick" ? -0.04 : 0.08;
      sfxEvents.push({ cue: b.sfxCue, atSec: Math.max(0, start + offset) });
    }

    const { clips, foundRatio } = buildBeatSubtitles({
      beatId: b.id,
      displayText: b.narrationDisplay,
      spokenText: b.narrationSpoken,
      pronunciationHints: b.pronunciationHints,
      highlightKeywords: b.highlightKeywords,
      words: v.wordsSpoken,
      beatStartSec: audioStart,
      spokenDurationSec: v.durationSec,
      maxEndSec: end - 0.04,
    });
    subtitleClips.push(...clips);
    alignmentRatios.push(foundRatio);

    const isDirectHttpTts = usedTtsEngine === "elevenlabs" || usedTtsEngine === "volcengine-seed-tts" || usedTtsEngine === "minimax-speech" || usedTtsEngine === "ark-seed-audio";
    const alignThreshold = isDirectHttpTts ? 0.85 : 0.8;
    if (foundRatio < alignThreshold) {
      qaReport.push(`节拍 ${b.id}：字幕对齐率 ${Math.round(foundRatio * 100)}%，请核对时间轴`);
    }
    const skipPlaceholderAsr = isDirectHttpTts || v.asrHeard === "(ElevenLabs direct alignment)" || v.asrHeard === "(Direct HTTP TTS alignment)";
    for (const w of v.asrWarnings) {
      qaReport.push(skipPlaceholderAsr ? `节拍 ${b.id}：${w}` : `节拍 ${b.id}：${w}（听写：「${v.asrHeard}」）`);
    }
    cursor = end;
  }

  const totalDuration = Math.max(2, cursor);
  const cutTiming: VideoCutTiming = { duration: totalDuration, beats: beatTimings, subtitles: subtitleClips };

  // 6. Resolve Visual Style (editorial_plate default), Daily Editorial Plate & Beat Visual Assets.
  const visualStyle: VideoVisualStyle =
    styleArg === "obsidian"
      ? "obsidian"
      : styleArg === "editorial" || styleArg === "editorial_plate"
        ? "editorial_plate"
        : (spec.visualStyle ?? "editorial_plate");
  spec = { ...spec, visualStyle };

  const resolvedAssets: Record<string, ResolvedVisualAsset> = {};
  let coverAsset: { src: string; aspectRatio?: number } | null = null;
  let plateSrc: string | null = null;
  let plateVideoForHook: string | null = injected.beats["plate-intro"]?.kind === "video" ? injected.beats["plate-intro"]!.file : null;

  const installPlateImage = async (imgPath: string) => {
    const ext = path.extname(imgPath).toLowerCase() || ".jpg";
    const rel = `media/plate${ext}`;
    await copyFile(imgPath, path.join(projectDir, rel));
    await copyFile(imgPath, path.join(coverProjectDir, rel));
    plateSrc = rel;
    if (!spec.plate?.palette) {
      const palette = await extractDailyPlatePalette(await readFile(imgPath));
      spec = { ...spec, plate: { ...(spec.plate ?? {}), palette } };
      console.log(`  已从每日头图自动提取晨报色板（paper=${palette.paperBg}, accent=${palette.accent}, sky=${palette.skyDark}）`);
    }
  };

  if (plateArg) {
    const absPlate = expand(plateArg);
    if (!(await existsNonEmpty(absPlate, 512))) fail(`找不到每日头图/视频：${absPlate}`);
    const pExt = path.extname(absPlate).toLowerCase();
    if ([".mp4", ".mov", ".webm"].includes(pExt)) {
      plateVideoForHook = absPlate;
      const stillPath = path.join(workDir, "plate-frame0.jpg");
      await run("ffmpeg", ["-y", "-loglevel", "error", "-i", absPlate, "-frames:v", "1", "-q:v", "2", stillPath]);
      await installPlateImage(stillPath);
    } else {
      await installPlateImage(absPlate);
    }
  } else if (visualStyle === "editorial_plate") {
    const rawUrl = spec.plate?.imageUrl?.trim();
    const plateFetchUrl = rawUrl
      ? (/^https?:\/\//.test(rawUrl) ? rawUrl : rawUrl.startsWith("/") ? `${base}${rawUrl}` : null)
      : (!specPathArg && token ? `${base}/api/wechat-video/${date}/plate.jpg` : null);
    if (plateFetchUrl) {
      const needsAuth = plateFetchUrl.startsWith(`${base}/api/wechat-video/`);
      const res = await fetch(plateFetchUrl, {
        headers: needsAuth && token ? { authorization: `Bearer ${token}` } : undefined,
        signal: AbortSignal.timeout(20_000),
      }).catch(() => null);
      if (res?.ok) {
        const ct = res.headers.get("content-type") ?? "";
        const ext = ct.includes("png") ? ".png" : ct.includes("webp") ? ".webp" : ".jpg";
        const dlPath = path.join(workDir, `plate-remote${ext}`);
        await writeFile(dlPath, Buffer.from(await res.arrayBuffer()));
        await installPlateImage(dlPath);
      }
    }
  }

  const copyCover = async (srcFile: string, ar?: number): Promise<{ src: string; aspectRatio?: number }> => {
    const ext = path.extname(srcFile) || ".jpg";
    const rel = `media/cover${ext}`;
    await copyFile(srcFile, path.join(projectDir, rel));
    await copyFile(srcFile, path.join(coverProjectDir, rel));
    return { src: rel, aspectRatio: ar };
  };

  const harvestedImages = new Map<string, string>();
  let harvestedUsed = 0;
  await mkdir(path.join(workDir, "harvested"), { recursive: true });

  if (injected.cover) {
    coverAsset = await copyCover(injected.cover);
  } else if (workerOut?.art.cover) {
    const f = path.join(workerExtractDir, workerOut.art.cover.src);
    if (await existsNonEmpty(f)) coverAsset = await copyCover(f, workerOut.art.cover.width / Math.max(1, workerOut.art.cover.height));
  } else if (spec.cover.entryKey && downloadedSources[spec.cover.entryKey]) {
    coverAsset = await copyCover(downloadedSources[spec.cover.entryKey]!);
  }

  for (let i = 0; i < spec.beats.length; i++) {
    const b = spec.beats[i]!;
    const bt = beatTimings[i]!;
    const beatDur = bt.end - bt.start;
    // 6a. GPU I2V B-roll, plate-intro MP4 (on hook), or injected MP4 -> pre-extend seamlessly for HyperFrames Track-0!
    const rawBroll = workerOut?.broll[b.id]
      ? path.join(workerExtractDir, workerOut.broll[b.id]!.src)
      : injected.beats[b.id]?.kind === "video"
        ? injected.beats[b.id]!.file
        : (b.type === "cold_open_hook" || b.id === "hook") && plateVideoForHook
          ? plateVideoForHook
          : null;

    if (rawBroll && await existsNonEmpty(rawBroll, 4096)) {
      const rel = `media/${b.id}.mp4`;
      await extendBrollForTrack0({ inputMp4: rawBroll, outputMp4: path.join(projectDir, rel), targetDurationSec: beatDur, fps });
      resolvedAssets[b.id] = { kind: "video", src: rel, aspectRatio: 9 / 16 };
      continue;
    }

    // 6b. Injected still image (--assets-dir) or GPU Editorial Art
    const rawArt = injected.beats[b.id]?.kind === "image"
      ? injected.beats[b.id]!.file
      : workerOut?.art[b.id]
        ? path.join(workerExtractDir, workerOut.art[b.id]!.src)
        : null;
    if (rawArt && await existsNonEmpty(rawArt, 1024)) {
      const ext = path.extname(rawArt) || ".jpg";
      const rel = `media/${b.id}${ext}`;
      await copyFile(rawArt, path.join(projectDir, rel));
      resolvedAssets[b.id] = { kind: "image", src: rel, isDocumentOrChart: false };
      continue;
    }

    // 6c. Verified Source Illustration (with PIL chart/document auto-classification!)
    const srcFile = b.entryKey ? downloadedSources[b.entryKey] : undefined;
    if (srcFile && await existsNonEmpty(srcFile, 1024)) {
      const ext = path.extname(srcFile) || ".jpg";
      const rel = `media/src-${b.id}${ext}`;
      await copyFile(srcFile, path.join(projectDir, rel));
      const meta = b.entryKey ? workerOut?.sourceImageMeta[b.entryKey] : undefined;
      resolvedAssets[b.id] = {
        kind: "image",
        src: rel,
        aspectRatio: meta?.aspectRatio,
        isDocumentOrChart: meta?.isDocumentOrChart ?? (b.type === "source_evidence"),
      };
      continue;
    }

    // 6d. Harvested primary-article og:image (cached locally so HyperFrames never depends on the network).
    const ogUrl = b.sourceImageUrl?.trim();
    if (ogUrl && /^https?:\/\//i.test(ogUrl)) {
      const cacheKey = sha256(ogUrl);
      // e-acc.ai img-proxy `mode=card` serves ~336 px thumbnails; prefer the full-size original (`u`), then the proxy.
      let inner: string | null = null;
      if (/\/api\/img-proxy\?/.test(ogUrl)) {
        try { inner = new URL(ogUrl).searchParams.get("u"); } catch { inner = null; }
      }
      const candidates = inner && /^https?:\/\//i.test(inner) ? [inner, ogUrl] : [ogUrl];
      let local = harvestedImages.get(cacheKey) ?? null;
      for (const cand of candidates) {
        if (local) break;
        local = await downloadSourceImage(cand, path.join(workDir, "harvested", `og-${cacheKey}`));
      }
      if (local) {
        harvestedImages.set(cacheKey, local);
        const rel = `media/og-${b.id}${path.extname(local)}`;
        await copyFile(local, path.join(projectDir, rel));
        resolvedAssets[b.id] = { kind: "image", src: rel, isDocumentOrChart: b.type === "source_evidence" };
        harvestedUsed += 1;
      } else {
        // Clear rejected/icon/unreachable remote URLs so the 16:9 compositor falls back to the 4K daily plate instead of loading site logos.
        b.sourceImageUrl = undefined;
      }
    }
  }
  // Also strip icon/logo URLs from story.sourceMedia so 16:9 never falls back to a site badge like qbitai_icon.png.
  for (const st of spec.stories) {
    if (Array.isArray(st.sourceMedia)) {
      st.sourceMedia = st.sourceMedia.filter(
        (m) => !/(?:^|[\/_.-])(?:favicon|icon|logo|avatar|sprite|pixel)(?:[\/_.-]|$)/i.test((m.url ?? "").split("?")[0] ?? ""),
      );
    }
  }
  if (harvestedUsed) console.log(`  已本地缓存 ${harvestedUsed} 张原文配图（og:image）供 9:16 / 16:9 画面使用。`);

  // 7. Section-Aware BGM Assembly + 3-Bus Mobile Broadcast Mastering (-14 LUFS / -1.0 dBTP).
  const bgmMood: "default" | "morning_observatory" = visualStyle === "editorial_plate" ? "morning_observatory" : "default";
  console.log(`母带混音（风格：${visualStyle} / 配乐：${bgmMood}，人声 EQ/压缩 + BGM 人声频段挖槽与侧链 + 微音效 + 两遍 -14 LUFS）`);
  const hasEgg = spec.beats.some((b) => b.bgmSection === "drop_comedy" || b.type === "egg_punchline");
  const bgmStems = workerOut?.bgm && !workerOut.bgm.fallbackRequired && workerOut.bgm.mainPath
    ? {
        mainPath: path.join(workerExtractDir, workerOut.bgm.mainPath),
        eggPath: workerOut.bgm.eggPath ? path.join(workerExtractDir, workerOut.bgm.eggPath) : undefined,
        bpm: workerOut.bgm.bpm ?? spec.bgmProfile.bpm,
      }
    : await ensureOfflineBgm(workDir, totalDuration, spec.bgmProfile.bpm, Number(date.replaceAll("-", "")) || 20261208, hasEgg, bgmMood);

  const bgmAssembledWav = path.join(workDir, "bgm_assembled.wav");
  await assembleSectionAwareBgm({
    mainPath: bgmStems.mainPath,
    eggPath: bgmStems.eggPath,
    sections: bgmSpans,
    totalDurationSec: totalDuration,
    outWav: bgmAssembledWav,
  });

  const masteredAudioPath = path.join(workDir, "sound.m4a");
  const masterResult = await masterBroadcastAudio({
    voiceBeats: beatTimings.map((bt) => ({ wavPath: beatVoiceMap.get(bt.beatId)!.wavPath, startSec: bt.audioStart })),
    bgmWavPath: bgmAssembledWav,
    sfxDir,
    sfxEvents,
    totalDurationSec: totalDuration,
    outPath: masteredAudioPath,
  });

  // 8. Build HyperFrames Compositions (Video + Dedicated Cover) & Pre-Flight Strict Lint.
  const [videoFonts, coverFonts] = await Promise.all([
    copyBroadcastFonts(projectDir, serifFontArg),
    copyBroadcastFonts(coverProjectDir, serifFontArg),
  ]);
  let gsapRel: string | undefined;
  if (localGsapPath) {
    await mkdir(path.join(projectDir, "vendor"), { recursive: true });
    await copyFile(localGsapPath, path.join(projectDir, "vendor", "gsap.min.js"));
    gsapRel = "vendor/gsap.min.js";
  }

  await writeFile(
    path.join(projectDir, "index.html"),
    renderVideoCompositionHtml(spec, cutTiming, {
      mode: "render",
      visualStyle,
      fonts: videoFonts,
      gsapSrc: gsapRel,
      assets: resolvedAssets,
      plateSrc,
      coverAsset,
      fps,
    }),
    "utf8",
  );
  await writeFile(
    path.join(coverProjectDir, "index.html"),
    renderCoverHtml(spec, { mode: "render", visualStyle, fonts: coverFonts, plateSrc, coverAsset }),
    "utf8",
  );

  console.log("HyperFrames 严格预检（lint --json）…");
  const projectDir16 = path.join(out, "_composition_16x9");
  const coverProjectDir16 = path.join(out, "_cover_composition_16x9");
  const lintDirs = [projectDir, coverProjectDir];
  if (formats.landscape) {
    // Clone the fully-populated 9:16 projects (media, fonts, vendored GSAP) and swap in native 16:9 compositions.
    await rm(projectDir16, { recursive: true, force: true });
    await rm(coverProjectDir16, { recursive: true, force: true });
    await cp(projectDir, projectDir16, { recursive: true });
    await cp(coverProjectDir, coverProjectDir16, { recursive: true });
    await writeFile(
      path.join(projectDir16, "index.html"),
      renderVideoComposition16x9Html(spec, mergeSubtitlesForLandscape(cutTiming, SUBTITLE_MAX_EM_16X9), {
        mode: "render",
        visualStyle,
        fonts: videoFonts,
        gsapSrc: gsapRel,
        assets: resolvedAssets,
        plateSrc,
        coverAsset,
        fps,
      }),
      "utf8",
    );
    await writeFile(
      path.join(coverProjectDir16, "index.html"),
      renderCover16x9Html(spec, { mode: "render", visualStyle, fonts: coverFonts, plateSrc, coverAsset }),
      "utf8",
    );
    lintDirs.push(projectDir16, coverProjectDir16);
  }
  for (const dir of lintDirs) {
    const { stdout } = await run("npx", ["-y", HYPERFRAMES, "lint", dir, "--json"], {
      env: { ...process.env, HYPERFRAMES_NO_TELEMETRY: "1" },
    });
    const lintJson = JSON.parse(stdout.trim()) as { ok?: boolean; errorCount?: number; errors?: unknown[] };
    if ((lintJson.errorCount ?? 0) > 0 || lintJson.ok === false) {
      fail(`HyperFrames lint 在 ${path.basename(dir)} 发现 ${lintJson.errorCount ?? "未知"} 个错误：${JSON.stringify(lintJson.errors ?? lintJson).slice(0, 600)}`);
    }
  }

  // 9. Render Main Video + Dedicated Dual-Crop Covers (9:16 + 3:4).
  console.log(`渲染成片（HyperFrames ${fps}fps）…`);
  const picturePath = path.join(workDir, "picture.mp4");
  await renderHyperframes(projectDir, picturePath, ["--fps", String(fps)]);

  const finalVideo = path.join(out, `AI早报-${date}.mp4`);
  await run("ffmpeg", [
    "-y", "-loglevel", "error",
    "-i", picturePath, "-i", masteredAudioPath,
    "-map", "0:v", "-map", "1:a",
    "-c:v", "copy", "-c:a", "copy",
    "-shortest", "-movflags", "+faststart", finalVideo,
  ]);

  console.log("渲染专属双比例封面（9:16 + 3:4 推荐流裁切）…");
  const coverFramesDir = path.join(workDir, "cover-frames");
  await mkdir(coverFramesDir, { recursive: true });
  await renderHyperframes(coverProjectDir, coverFramesDir, ["--fps", "30", "--format", "png-sequence"]);
  const pngs = (await readdir(coverFramesDir)).filter((f) => f.endsWith(".png")).sort();
  if (!pngs.length) fail("封面渲染未输出 PNG 帧。");
  const cover9x16 = path.join(out, "cover-9x16.png");
  const cover3x4 = path.join(out, "cover-3x4.png");
  await copyFile(path.join(coverFramesDir, pngs[0]!), cover9x16);
  await copyFile(cover9x16, path.join(out, "cover.png"));
  await run("ffmpeg", [
    "-y", "-loglevel", "error", "-i", cover9x16,
    "-vf", `crop=${COVER_3X4_CROP.width}:${COVER_3X4_CROP.height}:${COVER_3X4_CROP.x}:${COVER_3X4_CROP.y}`,
    cover3x4,
  ]);

  // 9b. Native 16:9 landscape master (same single audio master, zero extra TTS cost) + 16:9 thumbnail.
  let finalVideo16x9: string | null = null;
  let cover16x9: string | null = null;
  if (formats.landscape) {
    console.log(`渲染 16:9 横屏成片（1920×1080，共享同一条母带音轨）…`);
    const picture16 = path.join(workDir, "picture-16x9.mp4");
    await renderHyperframes(projectDir16, picture16, ["--fps", String(fps)]);
    finalVideo16x9 = path.join(out, `AI早报-${date}-16x9.mp4`);
    await run("ffmpeg", [
      "-y", "-loglevel", "error",
      "-i", picture16, "-i", masteredAudioPath,
      "-map", "0:v", "-map", "1:a",
      "-c:v", "copy", "-c:a", "copy",
      "-shortest", "-movflags", "+faststart", finalVideo16x9,
    ]);
    const coverFrames16 = path.join(workDir, "cover-frames-16x9");
    await mkdir(coverFrames16, { recursive: true });
    await renderHyperframes(coverProjectDir16, coverFrames16, ["--fps", "30", "--format", "png-sequence"]);
    const pngs16 = (await readdir(coverFrames16)).filter((f) => f.endsWith(".png")).sort();
    if (pngs16.length) {
      cover16x9 = path.join(out, "cover-16x9.png");
      await copyFile(path.join(coverFrames16, pngs16[0]!), cover16x9);
    } else {
      qaReport.push("16:9 封面渲染未输出 PNG 帧");
    }
  }

  // 10. Contact sheet (midpoint frame of every beat) + Publishing metadata + Metrics.
  const midFrames = beatTimings.map((bt) => Math.max(0, Math.round(((bt.start + bt.end) / 2) * fps)));
  const cols = Math.min(4, Math.max(1, midFrames.length));
  const rows = Math.ceil(midFrames.length / cols);
  await run("ffmpeg", [
    "-y", "-loglevel", "error", "-i", finalVideo,
    "-vf", `select='${midFrames.map((f) => `eq(n\\,${f})`).join("+")}',scale=270:480,tile=${cols}x${rows}:padding=8`,
    "-fps_mode", "vfr", "-frames:v", "1", path.join(out, "contact-sheet.jpg"),
  ]);

  // 10b. Per-beat visual QA (blank / low-variance frames + covers) -> qa-contact-sheet.jpg.
  const { outputI, outputTp } = masterResult.loudness;
  if (outputTp >= 0) qaReport.push(`编码后真峰值 ${outputTp} dBTP，存在削波风险，请降低峰值后复听。`);
  const finalDur = await probeMediaDuration(finalVideo);
  const pacing = reviewPacing(beatTimings, finalDur);
  qaReport.push(...pacing.warnings);
  if (pacing.note) console.log(pacing.note);
  let visualQa: Awaited<ReturnType<typeof runVisualQa>> | null = null;
  try {
    visualQa = await runVisualQa({
      outDir: out,
      video916: finalVideo,
      video169: finalVideo16x9,
      durationSec: finalDur,
      beats: beatTimings.map((bt) => {
        const b = spec.beats.find((x) => x.id === bt.beatId);
        return { id: bt.beatId, type: b?.type ?? "", start: bt.start, end: bt.end };
      }),
      covers: [cover9x16, cover3x4, ...(cover16x9 ? [cover16x9] : [])],
    });
    for (const issue of visualQa.issues) qaReport.push(`画面质检：${issue}`);
    console.log(`画面质检：${visualQa.frameCount - visualQa.blankFrames}/${visualQa.frameCount} 帧正常（${visualQa.contactSheetPath}）`);
  } catch (err) {
    qaReport.push(`画面质检未能完成：${err instanceof Error ? err.message.slice(0, 160) : String(err)}`);
  }

  // 10c. One-fish-many-eats publish pack + fact-check with exact final rendered chapter timestamps.
  let publishPackPaths: { publishPackPath: string; publishPackMdPath: string; factCheckPath: string } | null = null;
  let factCheckSummary: { needsReview: number; checkTime: number; verified: number } | null = null;
  try {
    const pack = await writePublishPackArtifacts(out, spec, {
      beatTimings: beatTimings.map((bt) => ({ beatId: bt.beatId, start: bt.start, end: bt.end })),
    });
    publishPackPaths = { publishPackPath: pack.publishPackPath, publishPackMdPath: pack.publishPackMdPath, factCheckPath: pack.factCheckPath };
    factCheckSummary = {
      needsReview: pack.factCheck.needsReviewCount,
      checkTime: pack.factCheck.checkTimeCount,
      verified: pack.factCheck.verifiedCount,
    };
  } catch (err) {
    qaReport.push("事实核对清单未生成，请检查原始分镜与信源。");
    console.warn(`  ⚠️ 多平台文案包/事实核验生成失败：${err instanceof Error ? err.message.slice(0, 200) : String(err)}`);
  }

  if (factCheckSummary?.needsReview) qaReport.push(`有 ${factCheckSummary.needsReview} 项未匹配来源，见 fact-check.json。请核对版本、单位和评测条件。`);
  await writeFile(path.join(out, "subtitles.srt"), formatSubtitlesSrt(subtitleClips), "utf8");
  await writeFile(path.join(out, "caption.txt"), spec.publishing.caption.trim() + "\n", "utf8");
  await writeFile(path.join(out, "pinned-comment.txt"), spec.publishing.pinnedComment.trim() + "\n", "utf8");
  await writeFile(path.join(out, "check.txt"), (qaReport.length ? qaReport.join("\n") : "没有发现问题。") + "\n", "utf8");

  const beatManifest: Record<string, MediaBeatResult> = {};
  for (let i = 0; i < spec.beats.length; i++) {
    const b = spec.beats[i]!;
    const v = beatVoiceMap.get(b.id)!;
    beatManifest[b.id] = {
      wavPath: `voice/${b.id}.wav`,
      durationSec: v.durationSec,
      pauseBeforeSec: beatTimings[i]!.audioStart - beatTimings[i]!.start,
      pauseAfterSec: beatTimings[i]!.end - beatTimings[i]!.audioEnd,
      wordsDisplay: v.wordsSpoken.map(([text, start, end]) => ({ text, start, end })),
      asrHeard: v.asrHeard,
      asrWarnings: v.asrWarnings,
      attempts: v.attempts,
      visualAsset: resolvedAssets[b.id] ?? null,
    };
  }
  const f0Beats = spec.beats.map((b) => {
    const v = beatVoiceMap.get(b.id)!;
    return { beatId: b.id, beatF0Hz: v.beatF0Hz ?? null, refF0Hz: v.refF0Hz ?? null, f0DeviationPct: v.f0DeviationPct ?? null };
  });
  const f0Devs = f0Beats.map((x) => x.f0DeviationPct).filter((n): n is number => typeof n === "number");
  const speakerConsistency = {
    refF0Hz: f0Beats.find((x) => x.refF0Hz)?.refF0Hz ?? null,
    maxDeviationPct: f0Devs.length ? Math.max(...f0Devs) : null,
    beats: f0Beats,
  };
  const avgAlignmentCoverage = alignmentRatios.length
    ? Number((alignmentRatios.reduce((a, b) => a + b, 0) / alignmentRatios.length).toFixed(3))
    : 1;
  const metricsPayload = {
    date,
    visualStyle,
    plateSrc,
    bgmMood,
    coverHookHeadline: spec.cover.hookHeadline,
    qualityScore: spec.meta?.qualityReport?.overallScore ?? null,
    alignmentCoverage: avgAlignmentCoverage,
    backend: resolvedBackend,
    gpuName,
    ttsEngine: usedTtsEngine,
    fps,
    durationSec: Number(finalDur.toFixed(2)),
    beatCount: spec.beats.length,
    formats: formats.landscape ? ["9x16", "16x9"] : ["9x16"],
    landscapeVideo: finalVideo16x9 ? path.basename(finalVideo16x9) : null,
    cadence: {
      speechTempo: postTempo,
      requestedSpeechTempo: speechTempo,
      silenceTrimmed: trimSilence,
      silenceTrimmedSec: Number(silenceTrimmedSec.toFixed(2)),
      rawVoiceSec: Number(rawVoiceSec.toFixed(2)),
      tightVoiceSec: Number(tightVoiceSec.toFixed(2)),
    },
    visualQa: visualQa
      ? { ok: visualQa.ok, frameCount: visualQa.frameCount, blankFrames: visualQa.blankFrames, contactSheet: path.basename(visualQa.contactSheetPath) }
      : null,
    pacing,
    factCheck: factCheckSummary,
    publishPack: publishPackPaths
      ? { json: path.basename(publishPackPaths.publishPackPath), markdown: path.basename(publishPackPaths.publishPackMdPath), factCheck: path.basename(publishPackPaths.factCheckPath) }
      : null,
    loudness: masterResult.loudness,
    speakerConsistency,
    totalElapsedMs: Date.now() - t0,
    workerTimingsMs: workerOut?.timingsMs ?? {},
    qaWarnings: qaReport,
    media: {
      date,
      backend: resolvedBackend,
      gpuName,
      ttsEngine: usedTtsEngine,
      beats: beatManifest,
      coverAsset: coverAsset ? { src: coverAsset.src, aspectRatio: coverAsset.aspectRatio ?? 0.5625 } : null,
      bgmStems: { mainPath: bgmStems.mainPath, eggPath: bgmStems.eggPath, bpm: bgmStems.bpm },
      sfxDir,
      timingsMs: { totalMs: Date.now() - t0 },
    } satisfies MediaExecutionResult,
  };
  await writeFile(path.join(out, "metrics.json"), JSON.stringify(metricsPayload, null, 2) + "\n", "utf8");

  // 11. Aggressive temp cleanup (protects Mac's limited free disk space!).
  await Promise.all([
    rm(workDir, { recursive: true, force: true }),
    rm(projectDir, { recursive: true, force: true }),
    rm(coverProjectDir, { recursive: true, force: true }),
    rm(projectDir16, { recursive: true, force: true }),
    rm(coverProjectDir16, { recursive: true, force: true }),
  ]);

  console.log(`\n✅ 完成：${finalVideo}（${finalDur.toFixed(1)} 秒，${fps}fps，后端：${resolvedBackend}${gpuName ? ` / ${gpuName}` : ""}，配音：${usedTtsEngine}）`);
  if (finalVideo16x9) console.log(`  16:9 横屏：${finalVideo16x9}`);
  console.log(`  9:16 封面：${cover9x16}`);
  console.log(`  3:4  封面：${cover3x4}`);
  if (cover16x9) console.log(`  16:9 封面：${cover16x9}`);
  console.log(`  分镜缩略图：${path.join(out, "contact-sheet.jpg")}`);
  if (visualQa) console.log(`  画面质检：${visualQa.contactSheetPath}`);
  if (publishPackPaths) console.log(`  多平台文案：${publishPackPaths.publishPackMdPath}`);
  console.log(`  描述文案：${path.join(out, "caption.txt")}`);
  console.log(`  置顶评论：${path.join(out, "pinned-comment.txt")}`);
  console.log(`  AAC 实测：${outputI} LUFS / ${outputTp} dBTP`);
  if (qaReport.length) {
    console.log(`\n⚠️  成片自检发现 ${qaReport.length} 处提醒（详见 check.txt）：\n${qaReport.map((r) => `  · ${r}`).join("\n")}`);
  } else {
    console.log("\n✅ 成片自检未发现异常。发布前请复听人名、数字和英文缩写。");
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
}
