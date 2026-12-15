// Active ElevenLabs Creator API (`eleven_v3` with `eleven_multilingual_v2` fallback) voice synthesis engine.
// Supports Instant Voice Cloning of the user's consent reference WAV (cached by SHA-256 so clones are never
// duplicated), W3C PLS IPA pronunciation dictionary sync, per-beat 8-emotion delivery steering, native
// `/with-timestamps` character->word alignment, and local SHA-256 beat caching.
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { DeliveryEmotion, DeliveryPace, PronunciationHint } from "@aihot/contracts/wechat-video";
import { buildElevenLabsPlsXml, loadTtsLexicon } from "./wechat-video-phonetics.ts";

const API_BASE = "https://api.elevenlabs.io/v1";
const CACHE_ROOT = path.join(homedir(), ".cache", "e-acc-video");

interface EmotionPreset {
  v3Tag: string;
  /** eleven_v3 accepts discrete tiers: 0.0 Creative (rich prosody), 0.5 Natural, 1.0 Robust. */
  v3Stability: 0.0 | 0.5 | 1.0;
  stability: number;
  similarityBoost: number;
  style: number;
  speed: number;
}

const EMOTION_PRESETS: Record<DeliveryEmotion, EmotionPreset> = {
  hook_punch: { v3Tag: "[excited]", v3Stability: 0.0, stability: 0.34, similarityBoost: 0.78, style: 0.48, speed: 1.08 },
  authoritative: { v3Tag: "", v3Stability: 0.5, stability: 0.45, similarityBoost: 0.80, style: 0.32, speed: 1.05 },
  analytical: { v3Tag: "[curious]", v3Stability: 0.0, stability: 0.42, similarityBoost: 0.80, style: 0.34, speed: 1.04 },
  urgent_brisk: { v3Tag: "[excited]", v3Stability: 0.0, stability: 0.36, similarityBoost: 0.78, style: 0.44, speed: 1.12 },
  conversational: { v3Tag: "", v3Stability: 0.0, stability: 0.36, similarityBoost: 0.78, style: 0.42, speed: 1.06 },
  deadpan_wry: { v3Tag: "[dryly]", v3Stability: 0.0, stability: 0.34, similarityBoost: 0.78, style: 0.46, speed: 1.02 },
  sober_factual: { v3Tag: "", v3Stability: 0.5, stability: 0.56, similarityBoost: 0.82, style: 0.16, speed: 1.00 },
  warm_cta: { v3Tag: "[warmly]", v3Stability: 0.0, stability: 0.40, similarityBoost: 0.78, style: 0.38, speed: 1.04 },
};

const PACE_MULTIPLIER: Record<DeliveryPace, number> = {
  fast: 1.04,
  medium: 1.00,
  measured: 0.96,
};

export interface ElevenLabsBeatInput {
  id: string;
  narrationDisplay: string;
  narrationSpoken: string;
  pronunciationHints: PronunciationHint[];
  emotion: DeliveryEmotion;
  pace: DeliveryPace;
}

export interface ElevenLabsBeatOutput {
  wavPath: string;
  durationSec: number;
  wordsSpoken: Array<[string, number, number]>;
  modelId: string;
  cached: boolean;
}

function sha256(buf: Buffer | string): string {
  return createHash("sha256").update(buf).digest("hex").slice(0, 20);
}

function runFfmpeg(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => { out += d.toString(); });
    child.stderr.on("data", (d: Buffer) => { err = (err + d.toString()).slice(-3000); });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`ffmpeg exited ${code}: ${err}`))));
  });
}

function probeDuration(filePath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", filePath], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d: Buffer) => { out += d.toString(); });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(Number(out.trim()) || 0) : reject(new Error(`ffprobe failed (${code})`))));
  });
}

interface ElevenVoiceItem {
  voice_id: string;
  name?: string;
  category?: string;
  labels?: Record<string, string | undefined>;
}

/** Scores available library voices so lively Mainland Mandarin conversational hosts win over sleepy audiobook voices. */
function scoreBroadcastVoice(v: ElevenVoiceItem, allowCloned: boolean): number {
  const cat = (v.category ?? "").toLowerCase();
  if (cat === "cloned" && !allowCloned) return -1000;
  const name = (v.name ?? "").toLowerCase();
  const desc = (v.labels?.descriptive ?? "").toLowerCase();
  const useCase = (v.labels?.use_case ?? "").toLowerCase();
  const lang = (v.labels?.language ?? "").toLowerCase();
  const accent = (v.labels?.accent ?? "").toLowerCase();
  const age = (v.labels?.age ?? "").toLowerCase();
  const gender = (v.labels?.gender ?? "").toLowerCase();

  let score = 0;
  if (cat === "cloned" && name.startsWith("e-acc-daily")) score += 200;
  if (cat === "professional") score += 40;
  if (cat === "premade") score += 20;

  // Prefer lively Mainland / Standard Mandarin conversational voices for short-video tech news
  if (lang === "zh" || /chinese|mandarin|中文|普通话|侯小猴/.test(name)) score += 60;
  if (/beijing|standard/.test(accent)) score += 25;
  if (/taiwan/.test(accent)) score -= 22;
  if (/upbeat|confident|energetic|warm|热情|真诚|活力/.test(`${name} ${desc}`)) score += 28;
  if (/social_media|conversational|news|informative/.test(useCase)) score += 22;
  if (age === "young") score += 12;
  if (gender === "male") score += 6;

  // Penalize overly sleepy/monotone audiobook voices and cartoon/anime characters
  if (/low-tones|sleepy|meditation|formal/.test(`${name} ${desc}`)) score -= 30;
  if (desc === "calm" && /narrative_story/.test(useCase)) score -= 18;
  if (/cartoon|anime|witch|girl|cute|bubbly|sweet|trickster|warrior|sheriff|labrador/.test(name)) score -= 120;
  if (/characters_animation/.test(useCase)) score -= 35;

  return score;
}

/** Checks subscription capabilities so we never attempt IVC or select cloned voices on plans without IVC. */
async function getSubscriptionCaps(apiKey: string): Promise<{ tier: string; canInstantClone: boolean }> {
  try {
    const res = await fetch(`${API_BASE}/user/subscription`, {
      headers: { "xi-api-key": apiKey },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return { tier: "unknown", canInstantClone: true };
    const sub = (await res.json()) as { tier?: string; can_use_instant_voice_cloning?: boolean };
    return {
      tier: sub.tier ?? "unknown",
      canInstantClone: sub.can_use_instant_voice_cloning !== false,
    };
  } catch {
    return { tier: "unknown", canInstantClone: true };
  }
}

/** Resolves voice_id from ELEVENLABS_VOICE_ID, cached Instant Voice Clone (when plan allows), or best Mandarin voice. */
async function ensureVoiceId(
  apiKey: string,
  explicitVoiceId?: string | null,
  refAudioPath?: string | null,
): Promise<{ voiceId: string; voiceLabel: string }> {
  if (explicitVoiceId?.trim()) {
    return { voiceId: explicitVoiceId.trim(), voiceLabel: `explicit:${explicitVoiceId.trim()}` };
  }
  await mkdir(CACHE_ROOT, { recursive: true });
  const cacheFile = path.join(CACHE_ROOT, "elevenlabs-voice.json");
  const caps = await getSubscriptionCaps(apiKey);

  if (refAudioPath && caps.canInstantClone) {
    const wavBytes = await readFile(refAudioPath);
    const hash = sha256(wavBytes);
    try {
      const cached = JSON.parse(await readFile(cacheFile, "utf8")) as { hash: string; voiceId: string };
      if (cached.hash === hash && cached.voiceId) {
        return { voiceId: cached.voiceId, voiceLabel: `cloned:e-acc-daily-${hash.slice(0, 8)}` };
      }
    } catch {
      // cache miss
    }
    const form = new FormData();
    form.append("name", `e-acc-daily-${hash.slice(0, 8)}`);
    form.append("description", "Consent-recorded host voice for e-acc.ai WeChat Channels AI News Daily");
    form.append("remove_background_noise", "true");
    form.append("files", new Blob([wavBytes], { type: "audio/wav" }), path.basename(refAudioPath));

    const res = await fetch(`${API_BASE}/voices/add`, {
      method: "POST",
      headers: { "xi-api-key": apiKey },
      body: form,
      signal: AbortSignal.timeout(60_000),
    });
    if (res.ok) {
      const data = (await res.json()) as { voice_id?: string };
      if (data.voice_id) {
        await writeFile(cacheFile, JSON.stringify({ hash, voiceId: data.voice_id }, null, 2));
        return { voiceId: data.voice_id, voiceLabel: `cloned:e-acc-daily-${hash.slice(0, 8)}` };
      }
    }
  } else if (refAudioPath && !caps.canInstantClone) {
    console.log(
      `  [elevenlabs] 当前方案（${caps.tier}）未开通 Instant Voice Cloning，自动选用账户中文播报音色（开通 Starter/Creator 后将自动克隆本人参考录音，或设置 ELEVENLABS_VOICE_ID）。`,
    );
  }

  // Fallback: rank available voices for Chinese/Mandarin news broadcast, excluding blocked clones.
  const listRes = await fetch(`${API_BASE}/voices`, {
    headers: { "xi-api-key": apiKey },
    signal: AbortSignal.timeout(20_000),
  });
  if (!listRes.ok) throw new Error(`ElevenLabs /voices failed (${listRes.status})`);
  const listed = (await listRes.json()) as { voices?: ElevenVoiceItem[] };
  const candidates = (listed.voices ?? []).filter((v) => caps.canInstantClone || (v.category ?? "").toLowerCase() !== "cloned");
  candidates.sort((a, b) => scoreBroadcastVoice(b, caps.canInstantClone) - scoreBroadcastVoice(a, caps.canInstantClone));
  const preferred = candidates[0];
  if (!preferred) throw new Error("No permitted ElevenLabs voices available in account.");
  return {
    voiceId: preferred.voice_id,
    voiceLabel: `${preferred.category ?? "voice"}:${preferred.name ?? preferred.voice_id}`,
  };
}

/** Uploads W3C PLS XML dictionary once per lexicon hash so ElevenLabs pronounces tech brands accurately. */
async function ensurePronunciationDictionary(apiKey: string): Promise<{ pronunciation_dictionary_id: string; version_id: string } | null> {
  await mkdir(CACHE_ROOT, { recursive: true });
  const xml = buildElevenLabsPlsXml(loadTtsLexicon());
  const hash = sha256(xml);
  const cacheFile = path.join(CACHE_ROOT, "elevenlabs-dict.json");
  try {
    const cached = JSON.parse(await readFile(cacheFile, "utf8")) as { hash: string; id: string; version_id: string };
    if (cached.hash === hash && cached.id && cached.version_id) {
      return { pronunciation_dictionary_id: cached.id, version_id: cached.version_id };
    }
  } catch {
    // upload below
  }

  const form = new FormData();
  form.append("name", `e-acc-tech-${hash.slice(0, 8)}`);
  form.append("description", "ZH+EN AI tech lexicon for e-acc.ai daily show");
  form.append("file", new Blob([xml], { type: "application/pls+xml" }), "tts-lexicon.pls");

  try {
    const res = await fetch(`${API_BASE}/pronunciation-dictionaries/add-from-file`, {
      method: "POST",
      headers: { "xi-api-key": apiKey },
      body: form,
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { id?: string; version_id?: string };
    if (!data.id || !data.version_id) return null;
    await writeFile(cacheFile, JSON.stringify({ hash, id: data.id, version_id: data.version_id }, null, 2));
    return { pronunciation_dictionary_id: data.id, version_id: data.version_id };
  } catch {
    return null;
  }
}

interface ElevenAlignment {
  characters: string[];
  character_start_times_seconds: number[];
  character_end_times_seconds: number[];
}

/** Converts ElevenLabs character-level alignment into word/Hanzi spans while safely stripping any inline `[tag]` markup. */
function parseElevenAlignment(align: ElevenAlignment | undefined): Array<[string, number, number]> {
  if (!align?.characters?.length) return [];
  const words: Array<[string, number, number]> = [];
  let asciiBuf = "";
  let asciiStart = 0;
  let asciiEnd = 0;

  const flushAscii = () => {
    if (asciiBuf) {
      words.push([asciiBuf, Number(asciiStart.toFixed(3)), Number(asciiEnd.toFixed(3))]);
      asciiBuf = "";
    }
  };

  let inBracket = false;
  for (let i = 0; i < align.characters.length; i++) {
    const ch = align.characters[i]!;
    const t0 = align.character_start_times_seconds[i] ?? 0;
    const t1 = align.character_end_times_seconds[i] ?? t0;
    if (ch === "[") {
      flushAscii();
      inBracket = true;
      continue;
    }
    if (inBracket) {
      if (ch === "]") inBracket = false;
      continue;
    }
    if (/[A-Za-z0-9.+-]/.test(ch)) {
      if (!asciiBuf) asciiStart = t0;
      asciiBuf += ch;
      asciiEnd = t1;
    } else {
      flushAscii();
      if (!/\s/.test(ch)) {
        words.push([ch, Number(t0.toFixed(3)), Number(t1.toFixed(3))]);
      }
    }
  }
  flushAscii();
  return words;
}

export async function synthesizeWithElevenLabs(options: {
  beats: ElevenLabsBeatInput[];
  outDir: string;
  apiKey?: string;
  voiceId?: string | null;
  refAudioPath?: string | null;
  modelId?: string;
  tempo?: number;
  onProgress?: (beatId: string, seconds: number, cached: boolean) => void;
}): Promise<{ voiceId: string; modelId: string; beats: Record<string, ElevenLabsBeatOutput> }> {
  const apiKey = (options.apiKey ?? process.env.ELEVENLABS_API_KEY ?? "").trim();
  if (!apiKey) throw new Error("ELEVENLABS_API_KEY is not set.");

  const { voiceId, voiceLabel } = await ensureVoiceId(
    apiKey,
    options.voiceId ?? process.env.ELEVENLABS_VOICE_ID,
    options.refAudioPath,
  );
  console.log(`  [elevenlabs] 选用音色：${voiceLabel} (${voiceId})`);
  const dictLocator = await ensurePronunciationDictionary(apiKey);
  const preferredModel = options.modelId ?? process.env.ELEVENLABS_MODEL_ID ?? "eleven_v3";
  const tempo = Number(options.tempo ?? process.env.VOICE_TEMPO) || 1.0;

  const voiceDir = path.join(options.outDir, "voice");
  const cacheDir = path.join(CACHE_ROOT, "elevenlabs-beats");
  await mkdir(voiceDir, { recursive: true });
  await mkdir(cacheDir, { recursive: true });

  const results: Record<string, ElevenLabsBeatOutput> = {};
  let activeModel = preferredModel;

  for (let beatIdx = 0; beatIdx < options.beats.length; beatIdx++) {
    const beat = options.beats[beatIdx]!;
    const prevText = beatIdx > 0 ? options.beats[beatIdx - 1]!.narrationSpoken.slice(-140) : "";
    const nextText = beatIdx + 1 < options.beats.length ? options.beats[beatIdx + 1]!.narrationSpoken.slice(0, 140) : "";
    const preset = EMOTION_PRESETS[beat.emotion] ?? EMOTION_PRESETS.conversational;
    const speed = Math.max(0.75, Math.min(1.2, Number((preset.speed * PACE_MULTIPLIER[beat.pace] * tempo).toFixed(2))));
    const keyHash = sha256(JSON.stringify({
      v: "prosody-v2",
      voiceId,
      activeModel,
      text: beat.narrationSpoken,
      prevText,
      nextText,
      emotion: beat.emotion,
      speed,
      dict: dictLocator?.version_id,
    }));
    const cachedWav = path.join(cacheDir, `${keyHash}.wav`);
    const cachedMeta = path.join(cacheDir, `${keyHash}.json`);
    const destWav = path.join(voiceDir, `${beat.id}.wav`);

    try {
      const st = await stat(cachedWav);
      if (st.size > 1024) {
        const meta = JSON.parse(await readFile(cachedMeta, "utf8")) as { durationSec: number; wordsSpoken: Array<[string, number, number]>; modelId: string };
        await writeFile(destWav, await readFile(cachedWav));
        results[beat.id] = { wavPath: destWav, durationSec: meta.durationSec, wordsSpoken: meta.wordsSpoken, modelId: meta.modelId, cached: true };
        options.onProgress?.(beat.id, meta.durationSec, true);
        continue;
      }
    } catch {
      // synthesize fresh
    }

    const tryPlans: Array<{ model: string; withDict: boolean; withTag: boolean; withSpeed: boolean; withCtx: boolean; minimalSettings: boolean }> =
      activeModel === "eleven_v3"
        ? [
            // eleven_v3 rejects previous_text/next_text with HTTP 400; keep withCtx for multilingual_v2 only.
            { model: "eleven_v3", withDict: Boolean(dictLocator), withTag: Boolean(preset.v3Tag), withSpeed: true, withCtx: false, minimalSettings: true },
            { model: "eleven_v3", withDict: false, withTag: Boolean(preset.v3Tag), withSpeed: true, withCtx: false, minimalSettings: true },
            { model: "eleven_v3", withDict: false, withTag: false, withSpeed: false, withCtx: false, minimalSettings: true },
            { model: "eleven_multilingual_v2", withDict: Boolean(dictLocator), withTag: false, withSpeed: true, withCtx: true, minimalSettings: false },
            { model: "eleven_multilingual_v2", withDict: false, withTag: false, withSpeed: false, withCtx: false, minimalSettings: false },
          ]
        : [
            { model: activeModel, withDict: Boolean(dictLocator), withTag: false, withSpeed: true, withCtx: true, minimalSettings: false },
            { model: activeModel, withDict: false, withTag: false, withSpeed: false, withCtx: false, minimalSettings: false },
          ];
    let respData: { audio_base64: string; alignment?: ElevenAlignment; normalized_alignment?: ElevenAlignment } | null = null;
    let usedModel = activeModel;

    for (const plan of tryPlans) {
      const textPayload = plan.withTag && preset.v3Tag ? `${preset.v3Tag} ${beat.narrationSpoken}` : beat.narrationSpoken;
      // eleven_v3 uses discrete stability tiers (0.0 Creative / 0.5 Natural / 1.0 Robust) and does not use v2-only style/speaker_boost.
      const voiceSettings: Record<string, unknown> = plan.minimalSettings
        ? {
            stability: plan.model === "eleven_v3" ? preset.v3Stability : preset.stability,
            similarity_boost: preset.similarityBoost,
          }
        : {
            stability: plan.model === "eleven_v3" ? preset.v3Stability : preset.stability,
            similarity_boost: preset.similarityBoost,
            style: preset.style,
            use_speaker_boost: true,
          };
      if (plan.withSpeed) voiceSettings.speed = speed;

      const body: Record<string, unknown> = {
        text: textPayload,
        model_id: plan.model,
        voice_settings: voiceSettings,
      };
      if (plan.withCtx && prevText) body.previous_text = prevText;
      if (plan.withCtx && nextText) body.next_text = nextText;
      if (plan.withDict && dictLocator) body.pronunciation_dictionary_locators = [dictLocator];

      // mp3_44100_128 is supported across all ElevenLabs tiers (Free/Starter/Creator/Pro) and transparent for mono speech.
      const res = await fetch(`${API_BASE}/text-to-speech/${encodeURIComponent(voiceId)}/with-timestamps?output_format=mp3_44100_128`, {
        method: "POST",
        headers: { "xi-api-key": apiKey, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(45_000),
      });
      if (res.ok) {
        respData = (await res.json()) as { audio_base64: string; alignment?: ElevenAlignment; normalized_alignment?: ElevenAlignment };
        usedModel = plan.model;
        activeModel = plan.model;
        break;
      }
      const errBody = await res.text().catch(() => "");
      if (plan === tryPlans.at(-1)) {
        throw new Error(`ElevenLabs TTS failed (${res.status}) on beat ${beat.id}: ${errBody.slice(0, 300)}`);
      }
      console.warn(`  [elevenlabs] beat=${beat.id} ${plan.model} (dict=${plan.withDict} tag=${plan.withTag} min=${plan.minimalSettings}) → HTTP ${res.status}, trying fallback…`);
    }

    if (!respData?.audio_base64) throw new Error(`ElevenLabs returned empty audio for beat ${beat.id}`);

    const tmpMp3 = path.join(voiceDir, `${beat.id}.raw.mp3`);
    await writeFile(tmpMp3, Buffer.from(respData.audio_base64, "base64"));
    // Convert cleanly to 48 kHz mono PCM WAV; preserve onset timing matching `/with-timestamps`.
    await runFfmpeg([
      "-y", "-loglevel", "error", "-i", tmpMp3,
      "-af", "aresample=48000,aformat=channel_layouts=mono",
      "-c:a", "pcm_s16le", destWav,
    ]);
    await import("node:fs/promises").then((fs) => fs.rm(tmpMp3, { force: true }));

    const durationSec = await probeDuration(destWav);
    const wordsSpoken = parseElevenAlignment(respData.alignment ?? respData.normalized_alignment);

    await writeFile(cachedWav, await readFile(destWav));
    await writeFile(cachedMeta, JSON.stringify({ durationSec, wordsSpoken, modelId: usedModel }, null, 2));
    results[beat.id] = { wavPath: destWav, durationSec, wordsSpoken, modelId: usedModel, cached: false };
    options.onProgress?.(beat.id, durationSec, false);
  }

  return { voiceId, modelId: activeModel, beats: results };
}
