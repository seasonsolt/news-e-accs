// Native-Chinese SOTA TTS adapters for zero-GPU Mac mini daily videos:
//   1. Volcengine Doubao Seed-TTS 2.0 (`openspeech.bytedance.com/api/v3/tts/unidirectional`)
//      - Authentic Mandarin+English short-video host prosody, `context_texts` acting & continuity steering,
//        native neural `speech_rate` (zero WSOLA artifacts), optional word/char timestamps.
//   2. MiniMax Speech-2.8-HD (`api.minimaxi.com/v1/t2a_v2`, auto-fallback to `speech-2.6-hd` / `speech-02-hd`)
//      - Top-ranked ZH+EN conversational cadence, native `emotion` + `speed`, `subtitle_enable` word timestamps.
// Both share SHA-256 beat caching, 48 kHz mono WAV normalization, and syllable-weighted timestamp fallback.
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { DeliveryEmotion, DeliveryPace, PronunciationHint } from "@aihot/contracts/wechat-video";

const CACHE_ROOT = path.join(homedir(), ".cache", "e-acc-video");

export type HybridTtsProvider = "ark-seed-audio" | "volcengine" | "minimax" | "elevenlabs";

export interface CnTtsBeatInput {
  id: string;
  narrationDisplay: string;
  narrationSpoken: string;
  pronunciationHints: PronunciationHint[];
  emotion: DeliveryEmotion;
  pace: DeliveryPace;
}

export interface CnTtsBeatOutput {
  wavPath: string;
  durationSec: number;
  wordsSpoken: Array<[string, number, number]>;
  modelId: string;
  cached: boolean;
}

export interface CnTtsRunOutput {
  provider: "ark-seed-audio" | "volcengine" | "minimax";
  ttsEngine: "ark-seed-audio" | "volcengine-seed-tts" | "minimax-speech";
  voiceId: string;
  modelId: string;
  beats: Record<string, CnTtsBeatOutput>;
}

/** Resolves which HTTP TTS provider to use (`auto` prefers native Chinese: ark-seed-audio -> volcengine -> minimax -> elevenlabs). */
export function resolveHybridTtsProvider(env: NodeJS.ProcessEnv = process.env): HybridTtsProvider {
  const pref = (env.WECHAT_VIDEO_TTS_PROVIDER ?? "auto").trim().toLowerCase();
  const hasArk = Boolean((env.VOLCENGINE_ARK_API_KEY ?? "").trim());
  const hasVolc = Boolean((env.VOLCENGINE_TTS_API_KEY ?? "").trim()
    || ((env.VOLCENGINE_TTS_APP_ID ?? "").trim() && (env.VOLCENGINE_TTS_ACCESS_KEY ?? "").trim()));
  const hasMinimax = Boolean((env.MINIMAX_API_KEY ?? "").trim());
  const hasEleven = Boolean((env.ELEVENLABS_API_KEY ?? "").trim());

  if (pref === "ark-seed-audio" || pref === "seed-audio" || pref === "ark") return "ark-seed-audio";
  if (pref === "volcengine" || pref === "doubao" || pref === "seed-tts") return "volcengine";
  if (pref === "minimax") return "minimax";
  if (pref === "elevenlabs") return "elevenlabs";

  if (hasArk) return "ark-seed-audio";
  if (hasVolc) return "volcengine";
  if (hasMinimax) return "minimax";
  if (hasEleven) return "elevenlabs";
  return "elevenlabs";
}

function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex").slice(0, 20);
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

/**
 * Syllable- and punctuation-weighted word timestamp fallback when a TTS voice omits per-word alignment.
 * Keeps kinetic subtitles naturally synchronized to Chinese clauses & English words.
 */
export function buildProportionalWordTimings(spokenText: string, durationSec: number): Array<[string, number, number]> {
  const clean = spokenText.replace(/<#[\d.]+#>/g, " ").trim();
  if (!clean || durationSec <= 0) return [];
  const rawTokens = clean.match(/[A-Za-z0-9.+-]+|[\u4e00-\u9fff]|[，。！？、；：,.!?;:]/gu) ?? [];
  if (!rawTokens.length) return [];

  const weights = rawTokens.map((tok) => {
    if (/^[。！？.!?]$/.test(tok)) return 2.2;
    if (/^[，、；：,;:\u2014]$/.test(tok)) return 1.25;
    if (/^[A-Za-z0-9.+-]+$/.test(tok)) return Math.max(1.1, Math.min(3.5, tok.length * 0.45));
    return 1.0;
  });
  const totalW = weights.reduce((a, b) => a + b, 0) || 1;
  const leadPad = Math.min(0.06, durationSec * 0.03);
  const tailPad = Math.min(0.08, durationSec * 0.04);
  const activeDur = Math.max(0.1, durationSec - leadPad - tailPad);

  const out: Array<[string, number, number]> = [];
  let cursor = leadPad;
  for (let i = 0; i < rawTokens.length; i++) {
    const tok = rawTokens[i]!;
    const span = (weights[i]! / totalW) * activeDur;
    const next = Math.min(durationSec, cursor + span);
    if (!/^[，。！？、；：,.!?;:]$/.test(tok)) {
      out.push([tok, Number(cursor.toFixed(3)), Number(next.toFixed(3))]);
    }
    cursor = next;
  }
  return out;
}

const PACE_FACTOR: Record<DeliveryPace, number> = {
  fast: 1.05,
  medium: 1.00,
  measured: 0.96,
};

// ── 1. Volcengine Doubao Seed-TTS 2.0 ─────────────────────────────────────────

const VOLC_EMOTION_DIRECTION: Record<DeliveryEmotion, { cue: string; rateBias: number }> = {
  hook_punch: { cue: "用松弛又有抓力的科技博主口吻直接抛悬念，重音落在数字和反差词上，语速轻快干脆。", rateBias: 10 },
  authoritative: { cue: "像懂行的资深科技主编和朋友拆解行业进展，自信自然、有轻重起伏，绝不念稿。", rateBias: 6 },
  analytical: { cue: "像朋友聊天讲透底层逻辑，自然带呼吸感，在转折处稍微放缓加重。", rateBias: 4 },
  urgent_brisk: { cue: "节奏明快利落，信息密度高但保持口语松弛感，像在分享刚刷到的重磅消息。", rateBias: 14 },
  conversational: { cue: "像老朋友面对面聊 AI 热点，自然松弛、有抑扬顿挫和真实停顿，绝不播音腔。", rateBias: 8 },
  deadpan_wry: { cue: "带着一点不动声色的冷幽默和反差感，前面平实铺垫、反转处轻挑语调。", rateBias: 2 },
  sober_factual: { cue: "语气平实克制、真诚清晰，保持自然呼吸停顿，不夸张不播音腔。", rateBias: 0 },
  warm_cta: { cue: "轻松热情地向观众抛出讨论问题，语气温和自然、尾音带点笑意。", rateBias: 4 },
};

function parseVolcTimestamps(chunks: Array<Record<string, unknown>>): Array<[string, number, number]> {
  const words: Array<[string, number, number]> = [];
  for (const ch of chunks) {
    const sent = ch.sentence as { words?: Array<{ word?: string; startTime?: number; endTime?: number; start_time?: number; end_time?: number }> } | undefined;
    const rawWords = sent?.words ?? (Array.isArray(ch.words) ? (ch.words as Array<Record<string, unknown>>) : []);
    for (const w of rawWords) {
      const rec = w as Record<string, unknown>;
      const text = String(rec.word ?? rec.text ?? "").trim();
      if (!text) continue;
      const rawStart = Number(rec.startTime ?? rec.start_time ?? rec.time_begin ?? NaN);
      const rawEnd = Number(rec.endTime ?? rec.end_time ?? rec.time_end ?? NaN);
      if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;
      // Volcengine returns seconds (or ms if > 1000 for short beats); normalize cleanly.
      const scale = rawEnd > 300 ? 0.001 : 1;
      const s = Math.max(0, rawStart * scale);
      const e = Math.max(s, rawEnd * scale);
      words.push([text, Number(s.toFixed(3)), Number(e.toFixed(3))]);
    }
  }
  return words;
}

export async function synthesizeWithVolcengine(options: {
  beats: CnTtsBeatInput[];
  outDir: string;
  speaker?: string;
  tempo?: number;
  onProgress?: (beatId: string, seconds: number, cached: boolean) => void;
}): Promise<CnTtsRunOutput> {
  const apiKey = (process.env.VOLCENGINE_TTS_API_KEY ?? "").trim();
  const appId = (process.env.VOLCENGINE_TTS_APP_ID ?? "").trim();
  const accessKey = (process.env.VOLCENGINE_TTS_ACCESS_KEY ?? "").trim();
  if (!apiKey && !(appId && accessKey)) {
    throw new Error("未配置火山引擎豆包语音凭据：请设置 VOLCENGINE_TTS_API_KEY（或 VOLCENGINE_TTS_APP_ID + VOLCENGINE_TTS_ACCESS_KEY）。");
  }
  const endpoint = (process.env.VOLCENGINE_TTS_URL ?? "https://openspeech.bytedance.com/api/v3/tts/unidirectional").trim();
  const resourceId = (process.env.VOLCENGINE_TTS_RESOURCE_ID ?? "seed-tts-2.0").trim() || "seed-tts-2.0";
  const speaker = (options.speaker ?? process.env.VOLCENGINE_TTS_SPEAKER ?? "zh_male_m191_uranus_bigtts").trim();
  const tempo = Number(options.tempo ?? process.env.VOICE_TEMPO) || 1.0;

  const voiceDir = path.join(options.outDir, "voice");
  const cacheDir = path.join(CACHE_ROOT, "volcengine-beats");
  await mkdir(voiceDir, { recursive: true });
  await mkdir(cacheDir, { recursive: true });

  console.log(`  [volcengine] 模型：${resourceId}｜音色：${speaker}`);

  const beatsOut: Record<string, CnTtsBeatOutput> = {};
  for (let i = 0; i < options.beats.length; i++) {
    const beat = options.beats[i]!;
    const dir = VOLC_EMOTION_DIRECTION[beat.emotion] ?? VOLC_EMOTION_DIRECTION.conversational;
    const prevContext = i > 0 ? `紧接上一句自然说下去（上一句：「${options.beats[i - 1]!.narrationSpoken.slice(-60)}」）` : "";
    const contextTexts = [dir.cue, ...(prevContext ? [prevContext] : [])];
    const paceDelta = Math.round((PACE_FACTOR[beat.pace] * tempo - 1) * 100);
    const speechRate = Math.max(-50, Math.min(100, dir.rateBias + paceDelta));

    const keyHash = sha256(JSON.stringify({
      v: "volc-v1",
      resourceId,
      speaker,
      text: beat.narrationSpoken,
      contextTexts,
      speechRate,
    }));
    const cachedWav = path.join(cacheDir, `${keyHash}.wav`);
    const cachedMeta = path.join(cacheDir, `${keyHash}.json`);
    const destWav = path.join(voiceDir, `${beat.id}.wav`);

    try {
      const st = await stat(cachedWav);
      if (st.size > 1024) {
        const meta = JSON.parse(await readFile(cachedMeta, "utf8")) as { durationSec: number; wordsSpoken: Array<[string, number, number]>; modelId: string };
        await writeFile(destWav, await readFile(cachedWav));
        beatsOut[beat.id] = { wavPath: destWav, durationSec: meta.durationSec, wordsSpoken: meta.wordsSpoken, modelId: meta.modelId, cached: true };
        options.onProgress?.(beat.id, meta.durationSec, true);
        continue;
      }
    } catch {
      // cache miss
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-Api-Resource-Id": resourceId,
      "X-Api-Request-Id": randomUUID(),
    };
    if (apiKey) {
      headers["X-Api-Key"] = apiKey;
    } else {
      headers["X-Api-App-Key"] = appId;
      headers["X-Api-Access-Key"] = accessKey;
    }

    const payload = {
      user: { uid: "eacc-video-host" },
      req_params: {
        text: beat.narrationSpoken,
        speaker,
        audio_params: {
          format: "mp3",
          sample_rate: 24000,
          speech_rate: speechRate,
          enable_timestamp: true,
        },
        context_texts: contextTexts,
        additions: JSON.stringify({
          disable_markdown_filter: true,
          enable_language_detector: true,
        }),
      },
    };

    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(45_000),
    });
    const rawBody = await res.text();
    if (!res.ok) {
      throw new Error(`Volcengine Seed-TTS failed (${res.status}) on beat ${beat.id}: ${rawBody.slice(0, 320)}`);
    }

    const audioBuffers: Buffer[] = [];
    const parsedChunks: Array<Record<string, unknown>> = [];
    for (const line of rawBody.split(/\r?\n/)) {
      const trimmed = line.replace(/^data:\s*/i, "").trim();
      if (!trimmed || trimmed === "[DONE]") continue;
      let chunk: Record<string, unknown>;
      try {
        chunk = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        continue;
      }
      parsedChunks.push(chunk);
      const code = Number(chunk.code ?? 0);
      if (code !== 0 && code !== 20000000) {
        throw new Error(`Volcengine Seed-TTS error code ${code} on beat ${beat.id}: ${String(chunk.message ?? trimmed).slice(0, 260)}`);
      }
      if (typeof chunk.data === "string" && chunk.data.length > 0) {
        audioBuffers.push(Buffer.from(chunk.data, "base64"));
      }
    }
    if (!audioBuffers.length) {
      throw new Error(`Volcengine Seed-TTS returned empty audio on beat ${beat.id}: ${rawBody.slice(0, 260)}`);
    }

    const tmpMp3 = path.join(voiceDir, `${beat.id}.raw.mp3`);
    await writeFile(tmpMp3, Buffer.concat(audioBuffers));
    try {
      await runFfmpeg([
        "-y", "-loglevel", "error", "-i", tmpMp3,
        "-af", "aresample=48000,aformat=channel_layouts=mono",
        "-c:a", "pcm_s16le", destWav,
      ]);
    } finally {
      await rm(tmpMp3, { force: true }).catch(() => {});
    }

    const durationSec = await probeDuration(destWav);
    const nativeWords = parseVolcTimestamps(parsedChunks);
    const wordsSpoken = nativeWords.length >= 2 ? nativeWords : buildProportionalWordTimings(beat.narrationSpoken, durationSec);

    await writeFile(cachedWav, await readFile(destWav));
    await writeFile(cachedMeta, JSON.stringify({ durationSec, wordsSpoken, modelId: resourceId }, null, 2));
    beatsOut[beat.id] = { wavPath: destWav, durationSec, wordsSpoken, modelId: resourceId, cached: false };
    options.onProgress?.(beat.id, durationSec, false);
  }

  return {
    provider: "volcengine",
    ttsEngine: "volcengine-seed-tts",
    voiceId: speaker,
    modelId: resourceId,
    beats: beatsOut,
  };
}

// ── 2. MiniMax Speech-2.8-HD (`t2a_v2`) ───────────────────────────────────────

const MINIMAX_EMOTION_PRESET: Record<DeliveryEmotion, { emotion: string; speed: number }> = {
  hook_punch: { emotion: "surprised", speed: 1.08 },
  authoritative: { emotion: "fluent", speed: 1.05 },
  analytical: { emotion: "fluent", speed: 1.03 },
  urgent_brisk: { emotion: "happy", speed: 1.11 },
  conversational: { emotion: "fluent", speed: 1.06 },
  deadpan_wry: { emotion: "calm", speed: 1.00 },
  sober_factual: { emotion: "calm", speed: 0.99 },
  warm_cta: { emotion: "happy", speed: 1.03 },
};

async function parseMinimaxSubtitleUrl(url: string): Promise<Array<[string, number, number]>> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      subtitles?: Array<{
        text?: string;
        time_begin?: number;
        time_end?: number;
        words?: Array<{ text?: string; word?: string; time_begin?: number; time_end?: number }>;
      }>;
    } | Array<{ text?: string; time_begin?: number; time_end?: number }>;
    const list = Array.isArray(data) ? data : (data.subtitles ?? []);
    const words: Array<[string, number, number]> = [];
    for (const item of list) {
      const nested = "words" in item && Array.isArray(item.words) ? item.words : null;
      if (nested?.length) {
        for (const w of nested) {
          const text = String(w.text ?? w.word ?? "").trim();
          const s = Number(w.time_begin ?? NaN) / 1000;
          const e = Number(w.time_end ?? NaN) / 1000;
          if (text && Number.isFinite(s) && Number.isFinite(e)) {
            words.push([text, Number(Math.max(0, s).toFixed(3)), Number(Math.max(s, e).toFixed(3))]);
          }
        }
      } else if (item.text) {
        const s = Number(item.time_begin ?? NaN) / 1000;
        const e = Number(item.time_end ?? NaN) / 1000;
        if (Number.isFinite(s) && Number.isFinite(e) && e > s) {
          // Distribute sentence-level MiniMax timestamps cleanly across its tokens
          const segWords = buildProportionalWordTimings(item.text, e - s);
          for (const [tok, ws, we] of segWords) {
            words.push([tok, Number((s + ws).toFixed(3)), Number((s + we).toFixed(3))]);
          }
        }
      }
    }
    return words;
  } catch {
    return [];
  }
}

export async function synthesizeWithMiniMax(options: {
  beats: CnTtsBeatInput[];
  outDir: string;
  voiceId?: string;
  model?: string;
  tempo?: number;
  onProgress?: (beatId: string, seconds: number, cached: boolean) => void;
}): Promise<CnTtsRunOutput> {
  const apiKey = (process.env.MINIMAX_API_KEY ?? "").trim();
  if (!apiKey) throw new Error("未配置 MINIMAX_API_KEY。");

  const baseUrl = (process.env.MINIMAX_BASE_URL ?? "https://api.minimaxi.com").trim().replace(/\/+$/, "");
  const preferredModel = (options.model ?? process.env.MINIMAX_TTS_MODEL ?? "speech-2.8-hd").trim();
  const voiceId = (options.voiceId ?? process.env.MINIMAX_VOICE_ID ?? "male-qn-jingying").trim();
  const tempo = Number(options.tempo ?? process.env.VOICE_TEMPO) || 1.0;

  const voiceDir = path.join(options.outDir, "voice");
  const cacheDir = path.join(CACHE_ROOT, "minimax-beats");
  await mkdir(voiceDir, { recursive: true });
  await mkdir(cacheDir, { recursive: true });

  console.log(`  [minimax] 模型：${preferredModel}｜音色：${voiceId}`);

  const modelChain = [...new Set([preferredModel, "speech-2.8-hd", "speech-2.6-hd", "speech-02-hd"])];
  let activeModel = preferredModel;
  const beatsOut: Record<string, CnTtsBeatOutput> = {};

  for (const beat of options.beats) {
    const preset = MINIMAX_EMOTION_PRESET[beat.emotion] ?? MINIMAX_EMOTION_PRESET.conversational;
    const speed = Math.max(0.7, Math.min(1.35, Number((preset.speed * PACE_FACTOR[beat.pace] * tempo).toFixed(2))));

    const keyHash = sha256(JSON.stringify({
      v: "minimax-v1",
      model: activeModel,
      voiceId,
      text: beat.narrationSpoken,
      emotion: preset.emotion,
      speed,
    }));
    const cachedWav = path.join(cacheDir, `${keyHash}.wav`);
    const cachedMeta = path.join(cacheDir, `${keyHash}.json`);
    const destWav = path.join(voiceDir, `${beat.id}.wav`);

    try {
      const st = await stat(cachedWav);
      if (st.size > 1024) {
        const meta = JSON.parse(await readFile(cachedMeta, "utf8")) as { durationSec: number; wordsSpoken: Array<[string, number, number]>; modelId: string };
        await writeFile(destWav, await readFile(cachedWav));
        beatsOut[beat.id] = { wavPath: destWav, durationSec: meta.durationSec, wordsSpoken: meta.wordsSpoken, modelId: meta.modelId, cached: true };
        options.onProgress?.(beat.id, meta.durationSec, true);
        continue;
      }
    } catch {
      // cache miss
    }

    let audioHex = "";
    let subtitleUrl = "";
    let usedModel = activeModel;
    const tryModels = [activeModel, ...modelChain.filter((m) => m !== activeModel)];

    for (const modelName of tryModels) {
      const payload = {
        model: modelName,
        text: beat.narrationSpoken,
        stream: false,
        output_format: "hex",
        subtitle_enable: true,
        subtitle_type: "word",
        voice_setting: {
          voice_id: voiceId,
          speed,
          vol: 1.0,
          pitch: 0,
          emotion: preset.emotion,
        },
        audio_setting: {
          sample_rate: 32000,
          bitrate: 128000,
          format: "mp3",
          channel: 1,
        },
      };
      const res = await fetch(`${baseUrl}/v1/t2a_v2`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(45_000),
      });
      const text = await res.text();
      type MinimaxT2aResponse = {
        base_resp?: { status_code?: number; status_msg?: string };
        data?: { audio?: string; subtitle_file?: string };
      };
      let parsed: MinimaxT2aResponse | null = null;
      try {
        parsed = JSON.parse(text) as MinimaxT2aResponse;
      } catch {
        // non-json error
      }
      if (res.ok && parsed?.base_resp?.status_code === 0 && parsed.data?.audio) {
        audioHex = parsed.data.audio;
        subtitleUrl = parsed.data.subtitle_file ?? "";
        usedModel = modelName;
        activeModel = modelName;
        break;
      }
      const errMsg = parsed?.base_resp?.status_msg ?? text.slice(0, 260);
      if (modelName === tryModels.at(-1)) {
        throw new Error(`MiniMax TTS failed (${res.status}) on beat ${beat.id}: ${errMsg}`);
      }
      console.warn(`  [minimax] model=${modelName} 失败（${errMsg.slice(0, 120)}），尝试回退下一版本…`);
    }

    const tmpMp3 = path.join(voiceDir, `${beat.id}.raw.mp3`);
    await writeFile(tmpMp3, Buffer.from(audioHex, "hex"));
    try {
      await runFfmpeg([
        "-y", "-loglevel", "error", "-i", tmpMp3,
        "-af", "aresample=48000,aformat=channel_layouts=mono",
        "-c:a", "pcm_s16le", destWav,
      ]);
    } finally {
      await rm(tmpMp3, { force: true }).catch(() => {});
    }

    const durationSec = await probeDuration(destWav);
    const subWords = subtitleUrl ? await parseMinimaxSubtitleUrl(subtitleUrl) : [];
    const wordsSpoken = subWords.length >= 2 ? subWords : buildProportionalWordTimings(beat.narrationSpoken, durationSec);

    await writeFile(cachedWav, await readFile(destWav));
    await writeFile(cachedMeta, JSON.stringify({ durationSec, wordsSpoken, modelId: usedModel }, null, 2));
    beatsOut[beat.id] = { wavPath: destWav, durationSec, wordsSpoken, modelId: usedModel, cached: false };
    options.onProgress?.(beat.id, durationSec, false);
  }

  return {
    provider: "minimax",
    ttsEngine: "minimax-speech",
    voiceId,
    modelId: activeModel,
    beats: beatsOut,
  };
}

// ── 3. Volcengine Ark Seed Audio 1.5 (`doubao-seed-audio-1-5-261128`) ─────────

export const ARK_SEED_AUDIO_DEFAULT_REF_TEMPO = 1.0;

export const ARK_SEED_AUDIO_PRESETS: Record<string, string> = {
  clone: "严格保持参考音频中说话人原本的真实音色、平稳语调和自然语速，像熟悉行业的工程师面对面平实聊近况，语气克制、松弛、真诚，不要夸张起伏、不要短视频营销号腔、不要播音腔",
  tech_male: "一位30岁左右、声音沉稳松弛的中文科技专栏作者男声，像和懂行朋友面对面平实聊行业动态，语速自然适中、克制不浮夸，不要短视频营销号腔、不要播音腔",
  tech_female: "一位声音清晰自然、克制沉稳的中文科技播客女声，像面对面平实拆解技术动态，语速自然适中、不刻意拔高不甜腻，不要短视频营销号腔、不要播音腔",
};

const ARK_EMOTION_CUE: Record<DeliveryEmotion, string> = {
  hook_punch: "平实自然地抛出开场问题，略带思考感，不要刻意拔高音调或夸张重读",
  authoritative: "语气平稳笃定、客观陈述核心事实，克制不渲染",
  analytical: "像面对面平实拆解背后逻辑，语气平和舒展，转折自然不刻意加重",
  urgent_brisk: "简洁清晰地交代一条行业新动态，语速自然利落但不赶不躁、不夸张惊叹",
  conversational: "自然随和、平实克制，像日常和懂行同事聊天",
  deadpan_wry: "克制平淡地说出事实里的反差，保持冷静克制，不要刻意挑音或夸张抖包袱",
  sober_factual: "语气平实冷静、客观克制、清晰稳健",
  warm_cta: "平和自然地抛出一个开放式问题，收尾轻松克制，不要刻意拉高或表演式笑意",
};

export function buildArkSeedAudioPrompt(opts: {
  narrationSpoken: string;
  emotion?: DeliveryEmotion;
  pace?: "fast" | "medium" | "measured";
  personaDesc: string;
  hasRefAudio: boolean;
}): string {
  const emotionCue = (opts.emotion ? ARK_EMOTION_CUE[opts.emotion] : undefined) ?? ARK_EMOTION_CUE.conversational;
  const paceCue =
    opts.pace === "fast"
      ? "语速自然偏紧凑，吐字清楚不赶拍"
      : opts.pace === "measured"
        ? "语速平稳舒展，留出自然气口"
        : "语速自然适中，保持日常聊天节奏";
  return [
    "纯人声干声，不要任何背景音乐、环境底噪或音效，人声自然清晰。",
    opts.hasRefAudio
      ? `忠实克隆参考音频中的说话人音色与日常说话方式，${opts.personaDesc}；本句语气：${emotionCue}，${paceCue}。`
      : `${opts.personaDesc}；本句语气：${emotionCue}，${paceCue}。`,
    `平实自然地逐字朗读引号内全部台词，不增字、不漏字、不加前缀、不要夸张腔调或刻意重音：「${opts.narrationSpoken}」`,
  ].join("\n");
}

async function encodeRefAudioDataUrl(
  audioPath: string,
  workDir: string,
  refTempo = ARK_SEED_AUDIO_DEFAULT_REF_TEMPO,
): Promise<{ dataUrl: string; hash: string }> {
  const bytes = await readFile(audioPath);
  const clampedTempo = Math.min(1.25, Math.max(0.9, Number.isFinite(refTempo) ? refTempo : ARK_SEED_AUDIO_DEFAULT_REF_TEMPO));
  const hash = createHash("sha256").update(bytes).update(`@${clampedTempo.toFixed(2)}`).digest("hex").slice(0, 16);
  const tmpMp3 = path.join(workDir, `ark-ref-${hash}.mp3`);
  try {
    // Keep the reference clip untouched at default 1.0x so Seed Audio 1.5 preserves the speaker's
    // authentic calm cadence without over-accelerated or hype delivery.
    const filters: string[] = [];
    if (clampedTempo > 1.08) {
      filters.push("silenceremove=stop_periods=-1:stop_duration=0.22:stop_threshold=-38dB");
    }
    if (Math.abs(clampedTempo - 1.0) > 0.01) {
      filters.push(`atempo=${clampedTempo.toFixed(3)}`);
    }
    const af = filters.length > 0 ? filters.join(",") : "anull";
    await runFfmpeg([
      "-y", "-loglevel", "error", "-i", audioPath,
      "-t", "12", "-af", af, "-ac", "1", "-ar", "24000", "-b:a", "128k",
      tmpMp3,
    ]);
    const mp3Bytes = await readFile(tmpMp3);
    return {
      dataUrl: `data:audio/mp3;base64,${mp3Bytes.toString("base64")}`,
      hash,
    };
  } finally {
    await rm(tmpMp3, { force: true }).catch(() => {});
  }
}

export async function synthesizeWithArkSeedAudio(options: {
  beats: CnTtsBeatInput[];
  outDir: string;
  refAudioPath?: string | null;
  preset?: string;
  model?: string;
  refTempo?: number;
  onProgress?: (beatId: string, seconds: number, cached: boolean) => void;
}): Promise<CnTtsRunOutput> {
  const apiKey = (process.env.VOLCENGINE_ARK_API_KEY ?? "").trim();
  if (!apiKey) throw new Error("未配置 VOLCENGINE_ARK_API_KEY。");

  const baseUrl = (process.env.VOLCENGINE_ARK_BASE_URL ?? "https://ark.cn-beijing.volces.com/api/v3").trim().replace(/\/+$/, "");
  const model = (options.model ?? process.env.VOLCENGINE_ARK_AUDIO_MODEL ?? "doubao-seed-audio-1-5-261128").trim();
  const presetKey = (options.preset ?? process.env.VOLCENGINE_ARK_AUDIO_PRESET ?? "clone").trim() || "clone";
  const refTempoRaw = Number(options.refTempo ?? process.env.VOLCENGINE_ARK_REF_TEMPO ?? ARK_SEED_AUDIO_DEFAULT_REF_TEMPO);
  const refTempo = Math.min(1.25, Math.max(0.9, Number.isFinite(refTempoRaw) ? refTempoRaw : ARK_SEED_AUDIO_DEFAULT_REF_TEMPO));

  const voiceDir = path.join(options.outDir, "voice");
  const cacheDir = path.join(CACHE_ROOT, "ark-seed-audio-beats");
  await mkdir(voiceDir, { recursive: true });
  await mkdir(cacheDir, { recursive: true });

  let refAudioDataUrl: string | null = null;
  let refHash = "none";
  const wantClone = presetKey === "clone" && Boolean(options.refAudioPath);
  if (wantClone && options.refAudioPath) {
    try {
      const st = await stat(options.refAudioPath);
      if (st.isFile() && st.size > 2048) {
        const enc = await encodeRefAudioDataUrl(options.refAudioPath, voiceDir, refTempo);
        refAudioDataUrl = enc.dataUrl;
        refHash = enc.hash;
      }
    } catch {
      // fall back to prompt persona if reference wav is missing
    }
  }

  const personaDesc = refAudioDataUrl
    ? ARK_SEED_AUDIO_PRESETS.clone!
    : (ARK_SEED_AUDIO_PRESETS[presetKey] ?? (presetKey === "clone" ? ARK_SEED_AUDIO_PRESETS.tech_male! : presetKey));

  console.log(`  [ark-seed-audio] 模型：${model}｜音色：${refAudioDataUrl ? `clone:${path.basename(options.refAudioPath!)} (refTempo=${refTempo.toFixed(2)}x)` : presetKey}`);

  // When generating without a local reference WAV, anchor Beat 0's output as reference_audio for Beats 1..N
  // so speaker identity stays 100% locked across the entire episode!
  let anchorRefDataUrl: string | null = refAudioDataUrl;
  let anchorRefHash = refHash;
  const beatsOut: Record<string, CnTtsBeatOutput> = {};

  for (let i = 0; i < options.beats.length; i++) {
    const beat = options.beats[i]!;
    const textPrompt = buildArkSeedAudioPrompt({
      narrationSpoken: beat.narrationSpoken,
      emotion: beat.emotion,
      pace: beat.pace,
      personaDesc,
      hasRefAudio: Boolean(anchorRefDataUrl),
    });

    const keyHash = sha256(JSON.stringify({
      v: "ark-seed-audio-v3",
      model,
      presetKey,
      refTempo,
      anchorRefHash,
      text: beat.narrationSpoken,
      emotion: beat.emotion,
      pace: beat.pace,
    }));
    const cachedWav = path.join(cacheDir, `${keyHash}.wav`);
    const cachedMeta = path.join(cacheDir, `${keyHash}.json`);
    const destWav = path.join(voiceDir, `${beat.id}.wav`);

    let hitCache = false;
    try {
      const st = await stat(cachedWav);
      if (st.size > 1024) {
        const meta = JSON.parse(await readFile(cachedMeta, "utf8")) as { durationSec: number; wordsSpoken: Array<[string, number, number]>; modelId: string };
        await writeFile(destWav, await readFile(cachedWav));
        beatsOut[beat.id] = { wavPath: destWav, durationSec: meta.durationSec, wordsSpoken: meta.wordsSpoken, modelId: meta.modelId, cached: true };
        options.onProgress?.(beat.id, meta.durationSec, true);
        hitCache = true;
      }
    } catch {
      // cache miss
    }

    if (!hitCache) {
      const contentItems: Array<Record<string, unknown>> = [{ type: "text", text: textPrompt }];
      if (anchorRefDataUrl) {
        contentItems.push({
          type: "audio_url",
          audio_url: { url: anchorRefDataUrl },
          role: "reference_audio",
        });
      }

      let audioUrl = "";
      let lastErr = "";
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const res = await fetch(`${baseUrl}/contents/generations`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({ model, content: contentItems }),
            signal: AbortSignal.timeout(120_000),
          });
          const raw = await res.text();
          type ArkAudioResp = {
            content?: { audios?: Array<{ url?: string }> };
            error?: { code?: string; message?: string };
          };
          let parsed: ArkAudioResp | null = null;
          try {
            parsed = JSON.parse(raw) as ArkAudioResp;
          } catch {
            // non-json
          }
          const url = parsed?.content?.audios?.[0]?.url ?? "";
          if (res.ok && url) {
            audioUrl = url;
            break;
          }
          lastErr = `HTTP ${res.status}: ${parsed?.error?.message ?? raw.slice(0, 260)}`;
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
        }
        if (attempt < 3) {
          console.warn(`  [ark-seed-audio] beat=${beat.id} 第 ${attempt} 次请求异常（${lastErr.slice(0, 120)}），2 秒后重试…`);
          await new Promise((r) => setTimeout(r, 2000 * attempt));
        }
      }
      if (!audioUrl) {
        throw new Error(`Volcengine Ark Seed Audio 1.5 failed on beat ${beat.id}: ${lastErr}`);
      }

      const audioRes = await fetch(audioUrl, { signal: AbortSignal.timeout(45_000) });
      if (!audioRes.ok) {
        throw new Error(`Failed to download Ark Seed Audio WAV (${audioRes.status}) on beat ${beat.id}`);
      }
      const tmpRaw = path.join(voiceDir, `${beat.id}.ark-raw.wav`);
      await writeFile(tmpRaw, Buffer.from(await audioRes.arrayBuffer()));
      try {
        await runFfmpeg([
          "-y", "-loglevel", "error", "-i", tmpRaw,
          "-af", "aresample=48000,aformat=channel_layouts=mono",
          "-c:a", "pcm_s16le", destWav,
        ]);
      } finally {
        await rm(tmpRaw, { force: true }).catch(() => {});
      }

      const durationSec = await probeDuration(destWav);
      const wordsSpoken = buildProportionalWordTimings(beat.narrationSpoken, durationSec);
      await writeFile(cachedWav, await readFile(destWav));
      await writeFile(cachedMeta, JSON.stringify({ durationSec, wordsSpoken, modelId: model }, null, 2));
      beatsOut[beat.id] = { wavPath: destWav, durationSec, wordsSpoken, modelId: model, cached: false };
      options.onProgress?.(beat.id, durationSec, false);
    }

    // Lock Beat 0's generated voice as reference anchor for Beats 1..N when no external ref WAV was supplied.
    if (!anchorRefDataUrl && i === 0) {
      const enc = await encodeRefAudioDataUrl(destWav, voiceDir);
      anchorRefDataUrl = enc.dataUrl;
      anchorRefHash = `self-${enc.hash}`;
    }
  }

  return {
    provider: "ark-seed-audio",
    ttsEngine: "ark-seed-audio",
    voiceId: refAudioDataUrl ? `clone:${path.basename(options.refAudioPath!)}` : presetKey,
    modelId: model,
    beats: beatsOut,
  };
}
