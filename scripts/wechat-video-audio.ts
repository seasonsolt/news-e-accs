// Mobile Broadcast Audio Mastering Engine (FFmpeg 8.0.1+) & HyperFrames Track-0 B-Roll Loop Extender.
// Implements 3-bus broadcast mixing (Voice EQ/De-ess/Comp + BGM Vocal-Pocket EQ Carve & Smooth Sidechain +
// Sample-Accurate Unducked Micro-SFX Bus) + 2-Pass Linear Loudnorm (-14 LUFS, -1.0 dBTP, LRA 7).
import { spawn } from "node:child_process";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { BgmSection, SfxCue } from "@aihot/contracts/wechat-video";

const SFX_GAINS_DB: Record<Exclude<SfxCue, "none">, number> = {
  impact: -5.5,
  whoosh: -10.5,
  data_pop: -7.5,
  rapid_tick: -8.5,
  quote_chime: -11.0,
  egg_stamp: -6.5,
  closing_chime: -8.0,
};

function runCmd(cmd: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => { stdout += d.toString(); });
    child.stderr.on("data", (d: Buffer) => { stderr += d.toString(); });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve({ stdout, stderr }) : reject(new Error(`${cmd} exited ${code}\n${stderr.slice(-3000)}`)),
    );
  });
}

export async function probeMediaDuration(filePath: string): Promise<number> {
  const { stdout } = await runCmd("ffprobe", [
    "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", filePath,
  ]);
  return Number(stdout.trim()) || 0;
}

function runCmdBuffer(cmd: string, args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => { chunks.push(d); });
    child.stderr.on("data", (d: Buffer) => { stderr = (stderr + d.toString()).slice(-3000); });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`${cmd} exited ${code}\n${stderr}`)),
    );
  });
}

const TIGHTEN_SR = 48_000;

function encodeMonoWav(samples: Int16Array, sampleRate: number): Buffer {
  const dataBytes = samples.length * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(samples[i]!, 44 + i * 2);
  return buf;
}

export interface TightenVoiceOptions {
  inWav: string;
  outWav: string;
  words: ReadonlyArray<readonly [string, number, number]>;
  /** Final playback speed applied with FFmpeg native `atempo` (1.00..1.30). */
  tempo: number;
  trimSilence: boolean;
  /** Frames quieter than this count as silence (default -42 dBFS, preserving soft human breaths). */
  silenceDb?: number;
  /** Internal pauses longer than this are gently shortened (default 550 ms, preserving natural rhetorical beats). */
  maxInternalGapMs?: number;
  /** Length an abnormally long internal pause is shortened to (default 260 ms). */
  keepInternalGapMs?: number;
  /** Leading/trailing silence longer than this is trimmed (default 180 ms). */
  maxEdgeSilenceMs?: number;
  /** Leading/trailing silence kept after trimming (default 80 ms). */
  keepEdgeSilenceMs?: number;
  /** Linear crossfade at every cut joint (default 20 ms). */
  crossfadeMs?: number;
}

export interface TightenVoiceResult {
  wavPath: string;
  durationSec: number;
  words: Array<[string, number, number]>;
  sourceDurationSec: number;
  removedSilenceSec: number;
  cuts: number;
  tempo: number;
}

/**
 * Tightens one synthesized beat for brisk broadcast delivery without rubberband:
 * 1. Pure-Node 10 ms RMS scan compresses internal pauses > 280 ms to 110 ms and trims edge silence > 90 ms
 *    to 45 ms, joining kept segments with a 15 ms linear crossfade (click-free).
 * 2. Speeds speech up with FFmpeg native `atempo`.
 * 3. Remaps every word timing through the exact piecewise cut map, then divides by tempo, so forced-aligned
 *    subtitles never drift from the tightened audio.
 */
export async function tightenBeatVoice(opts: TightenVoiceOptions): Promise<TightenVoiceResult> {
  const tempo = Math.min(1.3, Math.max(1.0, Number.isFinite(opts.tempo) ? opts.tempo : 1.0));
  const silenceDb = opts.silenceDb ?? -42;
  const frame = Math.round(TIGHTEN_SR * 0.01);
  const toSamples = (ms: number) => Math.round((ms / 1000) * TIGHTEN_SR);
  const maxInternal = toSamples(opts.maxInternalGapMs ?? 420);
  const keepInternal = toSamples(opts.keepInternalGapMs ?? 190);
  const maxEdge = toSamples(opts.maxEdgeSilenceMs ?? 140);
  const keepEdge = toSamples(opts.keepEdgeSilenceMs ?? 60);
  const xfade = Math.max(1, toSamples(opts.crossfadeMs ?? 20));

  await mkdir(path.dirname(opts.outWav), { recursive: true });
  const raw = await runCmdBuffer("ffmpeg", [
    "-v", "error", "-i", opts.inWav, "-ac", "1", "-ar", String(TIGHTEN_SR), "-f", "s16le", "-acodec", "pcm_s16le", "pipe:1",
  ]);
  const sampleCount = Math.floor(raw.byteLength / 2);
  const src = raw.byteOffset % 2 === 0
    ? new Int16Array(raw.buffer, raw.byteOffset, sampleCount)
    : Int16Array.from({ length: sampleCount }, (_, i) => raw.readInt16LE(i * 2));
  const total = src.length;
  const sourceDurationSec = total / TIGHTEN_SR;

  // Kept segments in source samples: [start, end).
  let segments: Array<[number, number]> = [[0, total]];
  if (opts.trimSilence && total > frame * 4) {
    const threshold = 32768 * 10 ** (silenceDb / 20);
    const frames = Math.ceil(total / frame);
    const silent = new Uint8Array(frames);
    for (let f = 0; f < frames; f++) {
      const s0 = f * frame;
      const s1 = Math.min(total, s0 + frame);
      let acc = 0;
      for (let i = s0; i < s1; i++) acc += src[i]! * src[i]!;
      silent[f] = Math.sqrt(acc / Math.max(1, s1 - s0)) < threshold ? 1 : 0;
    }
    const runs: Array<[number, number]> = [];
    for (let f = 0; f < frames; ) {
      if (!silent[f]) { f++; continue; }
      let g = f;
      while (g < frames && silent[g]) g++;
      runs.push([f * frame, Math.min(total, g * frame)]);
      f = g;
    }
    const removed: Array<[number, number]> = [];
    for (const [rs, re] of runs) {
      const len = re - rs;
      if (rs === 0 && re >= total) break; // fully silent clip: leave untouched
      if (rs === 0) {
        if (len > maxEdge) removed.push([0, re - keepEdge]);
      } else if (re >= total) {
        if (len > maxEdge) removed.push([rs + keepEdge, total]);
      } else if (len > maxInternal) {
        const half = Math.floor(keepInternal / 2);
        removed.push([rs + half, re - (keepInternal - half)]);
      }
    }
    if (removed.length) {
      segments = [];
      let cursor = 0;
      for (const [a, b] of removed) {
        if (a > cursor) segments.push([cursor, a]);
        cursor = Math.max(cursor, b);
      }
      if (cursor < total) segments.push([cursor, total]);
      segments = segments.filter(([a, b]) => b - a > 0);
      if (!segments.length) segments = [[0, total]];
    }
  }

  // Stitch kept segments with linear crossfades at internal joints.
  const outStarts: number[] = [];
  let outLen = 0;
  for (let k = 0; k < segments.length; k++) {
    const [a, b] = segments[k]!;
    const len = b - a;
    const overlap = k === 0 ? 0 : Math.min(xfade, len, segments[k - 1]![1] - segments[k - 1]![0]);
    const start = Math.max(0, outLen - overlap);
    outStarts.push(start);
    outLen = start + len;
  }
  const out = new Int16Array(outLen);
  const mix = new Float64Array(outLen);
  for (let k = 0; k < segments.length; k++) {
    const [a, b] = segments[k]!;
    const len = b - a;
    const start = outStarts[k]!;
    const fadeIn = k === 0 ? 0 : Math.min(xfade, len, outLen);
    const nextStart = k + 1 < segments.length ? outStarts[k + 1]! : start + len;
    const fadeOut = Math.max(0, start + len - nextStart);
    for (let i = 0; i < len; i++) {
      let gain = 1;
      if (fadeIn > 0 && i < fadeIn) gain *= i / fadeIn;
      if (fadeOut > 0 && i >= len - fadeOut) gain *= (len - i) / fadeOut;
      mix[start + i] = mix[start + i]! + src[a + i]! * gain;
    }
  }
  for (let i = 0; i < outLen; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(mix[i]!)));

  const mapTime = (t: number): number => {
    const s = t * TIGHTEN_SR;
    for (let k = 0; k < segments.length; k++) {
      const [a, b] = segments[k]!;
      if (s < a) return outStarts[k]! / TIGHTEN_SR;
      if (s <= b) return (outStarts[k]! + (s - a)) / TIGHTEN_SR;
    }
    return outLen / TIGHTEN_SR;
  };

  const trimmedWav = tempo === 1 ? opts.outWav : `${opts.outWav}.trim.wav`;
  await writeFile(trimmedWav, encodeMonoWav(out, TIGHTEN_SR));
  if (tempo !== 1) {
    try {
      await runCmd("ffmpeg", [
        "-y", "-loglevel", "error", "-i", trimmedWav,
        "-af", `atempo=${tempo.toFixed(4)}`,
        "-ar", String(TIGHTEN_SR), "-ac", "1", "-c:a", "pcm_s16le", opts.outWav,
      ]);
    } finally {
      await rm(trimmedWav, { force: true });
    }
  }

  const durationSec = (await probeMediaDuration(opts.outWav)) || outLen / TIGHTEN_SR / tempo;
  const words: Array<[string, number, number]> = opts.words.map(([w, s, e]) => {
    const ns = Math.min(durationSec, mapTime(Math.max(0, s)) / tempo);
    const ne = Math.min(durationSec, Math.max(ns, mapTime(Math.max(0, e)) / tempo));
    return [w, Number(ns.toFixed(3)), Number(ne.toFixed(3))];
  });

  return {
    wavPath: opts.outWav,
    durationSec,
    words,
    sourceDurationSec,
    removedSilenceSec: Math.max(0, sourceDurationSec - outLen / TIGHTEN_SR),
    cuts: Math.max(0, segments.length - 1) + (segments[0]![0] > 0 ? 1 : 0) + (segments.at(-1)![1] < total ? 1 : 0),
    tempo,
  };
}

/**
 * Normalizes a 3-5s GPU I2V B-roll clip to exact HyperFrames v0.8.162 Track-0 requirements:
 * - Exact target 1080x1920 vertical fill (Lanczos + yuv420p), CFR 30/60 fps, muted (-an)
 * - Seamlessly extended via ping-pong boomerang + 0.35s crossfade whenever beatDuration > srcDuration
 *   (avoids HyperFrames skipping `<video loop>` clips during finite frame extraction).
 */
export async function extendBrollForTrack0(options: {
  inputMp4: string;
  outputMp4: string;
  targetDurationSec: number;
  width?: number;
  height?: number;
  fps?: number;
}): Promise<void> {
  const width = options.width ?? 1080;
  const height = options.height ?? 1920;
  const fps = options.fps ?? 30;
  const wantDur = Math.max(0.5, options.targetDurationSec + 0.15);
  const srcDur = await probeMediaDuration(options.inputMp4);
  await mkdir(path.dirname(options.outputMp4), { recursive: true });

  const scaleFilter = `scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${width}:${height},fps=${fps},format=yuv420p`;

  if (srcDur <= 0.2 || srcDur >= wantDur) {
    await runCmd("ffmpeg", [
      "-y", "-loglevel", "error", "-i", options.inputMp4,
      "-vf", scaleFilter,
      "-t", wantDur.toFixed(3),
      "-c:v", "libx264", "-preset", "fast", "-crf", "16", "-pix_fmt", "yuv420p",
      "-an", "-movflags", "+faststart", options.outputMp4,
    ]);
    return;
  }

  // Build one seamless forward+reverse boomerang unit (~2*srcDur - fade), then loop cleanly to wantDur.
  const fade = Math.min(0.35, srcDur * 0.18);
  const offset = Math.max(0.1, srcDur - fade);
  const boomerangTmp = `${options.outputMp4}.boom.mp4`;
  await runCmd("ffmpeg", [
    "-y", "-loglevel", "error", "-i", options.inputMp4,
    "-filter_complex",
    `[0:v]${scaleFilter},split=2[fwd][rev_in];` +
      `[rev_in]reverse,trim=start_frame=1,setpts=PTS-STARTPTS[rev];` +
      `[fwd][rev]xfade=transition=fade:duration=${fade.toFixed(3)}:offset=${offset.toFixed(3)},format=yuv420p[outv]`,
    "-map", "[outv]",
    "-c:v", "libx264", "-preset", "fast", "-crf", "15", "-pix_fmt", "yuv420p", "-an",
    boomerangTmp,
  ]);

  try {
    await runCmd("ffmpeg", [
      "-y", "-loglevel", "error", "-stream_loop", "-1", "-i", boomerangTmp,
      "-t", wantDur.toFixed(3),
      "-c:v", "libx264", "-preset", "fast", "-crf", "16", "-pix_fmt", "yuv420p",
      "-r", String(fps), "-an", "-movflags", "+faststart", options.outputMp4,
    ]);
  } finally {
    await rm(boomerangTmp, { force: true });
  }
}

export interface BgmSectionSpan {
  section: BgmSection;
  startSec: number;
  endSec: number;
}

/**
 * Sculpts section-aware broadcast underscore (48 kHz stereo WAV) from key/BPM-locked stems:
 * - intro_sting: crisp full-spectrum opener
 * - bed_analytical: warm 4.5 kHz low-pass tint for focused deep-dive clarity
 * - bed_driving: bright open high-shelf (+1.5 dB @ 6 kHz) for rapid-fire energy
 * - drop_comedy: crisp 150ms crossfade beat-drop into dry marimba/pizzicato stem_egg
 * - outro_swell: smooth resolve & exponential tail fade
 */
export async function assembleSectionAwareBgm(options: {
  mainPath: string;
  eggPath?: string;
  sections: BgmSectionSpan[];
  totalDurationSec: number;
  outWav: string;
}): Promise<void> {
  const dur = Math.max(5, options.totalDurationSec);
  await mkdir(path.dirname(options.outWav), { recursive: true });
  const hasEgg = Boolean(options.eggPath && await stat(options.eggPath).then((s) => s.size > 1024).catch(() => false));
  const eggSpan = hasEgg ? options.sections.find((s) => s.section === "drop_comedy") : undefined;
  const drivingSpans = options.sections.filter((s) => s.section === "bed_driving");
  const analyticalSpans = options.sections.filter((s) => s.section === "bed_analytical");

  // Build time-window expressions for subtle section EQ sculpting on the main stem.
  const inRanges = (spans: BgmSectionSpan[]) =>
    spans.length ? spans.map((s) => `between(t,${s.startSec.toFixed(3)},${s.endSec.toFixed(3)})`).join("+") : "0";

  const mainFilters: string[] = [
    "aresample=48000",
    "aformat=sample_rates=48000:channel_layouts=stereo",
    `atrim=0:${dur.toFixed(3)}`,
    "asetpts=PTS-STARTPTS",
  ];
  if (analyticalSpans.length) {
    // Gently soften top-end harmonics during deep analytical narration.
    mainFilters.push(`lowpass=f=4600:enable='${inRanges(analyticalSpans)}'`);
  }
  if (drivingSpans.length) {
    // Open subtle top-end sparkle during rapid-fire news hits.
    mainFilters.push(`treble=g=1.6:f=6000:enable='${inRanges(drivingSpans)}'`);
  }
  const fadeStart = Math.max(0, dur - 1.6);
  mainFilters.push(`afade=t=out:st=${fadeStart.toFixed(3)}:d=1.6:curve=qsin`);

  if (!eggSpan || !options.eggPath) {
    await runCmd("ffmpeg", [
      "-y", "-loglevel", "error",
      "-stream_loop", "-1", "-i", options.mainPath,
      "-af", mainFilters.join(","),
      "-c:a", "pcm_s16le", options.outWav,
    ]);
    return;
  }

  // Swap cleanly into stem_egg during drop_comedy with a crisp 150ms musical beat-drop!
  const es = Math.max(0.2, eggSpan.startSec);
  const ee = Math.min(dur, eggSpan.endSec);
  const xfade = 0.15;
  const eggDur = Math.max(0.4, ee - es + xfade);
  const delayMs = Math.round(es * 1000);

  const filterComplex = [
    `[0:a]${mainFilters.join(",")},` +
      `volume='if(between(t,${es.toFixed(3)},${ee.toFixed(3)}),0,1)':eval=frame[main_cut]`,
    `[1:a]aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:${eggDur.toFixed(3)},` +
      `afade=t=in:st=0:d=${xfade}:curve=qsin,afade=t=out:st=${Math.max(0, eggDur - xfade).toFixed(3)}:d=${xfade}:curve=qsin,` +
      `adelay=${delayMs}|${delayMs},apad=whole_dur=${dur.toFixed(3)}[egg_bed]`,
    `[main_cut][egg_bed]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[bgm_out]`,
  ].join(";");

  await runCmd("ffmpeg", [
    "-y", "-loglevel", "error",
    "-stream_loop", "-1", "-i", options.mainPath,
    "-stream_loop", "-1", "-i", options.eggPath,
    "-filter_complex", filterComplex,
    "-map", "[bgm_out]", "-c:a", "pcm_s16le", options.outWav,
  ]);
}

export interface VoicePlacement {
  wavPath: string;
  startSec: number;
}

export interface SfxEvent {
  /** Name of the cue's WAV in the SFX kit. */
  cue: SfxCue | (string & {});
  atSec: number;
  /** Level in the mix, for a cue set of its own (「AI 一问」). The daily news video's cues take theirs from SFX_GAINS_DB. */
  gainDb?: number;
}

export interface LoudnessMetrics {
  inputI: number;
  inputTp: number;
  inputLra: number;
  outputI: number;
  outputTp: number;
  targetI: number;
  targetTp: number;
}

async function measureLoudness(input: string) {
  const { stderr } = await runCmd("ffmpeg", [
    "-nostats", "-i", input, "-vn", "-af", "loudnorm=I=-14:TP=-1.0:LRA=7:print_format=json", "-f", "null", "-",
  ]);
  const match = stderr.match(/\{\s*"input_i"[\s\S]*?\}/);
  if (!match) throw new Error("未读取到音轨响度");
  const stats = JSON.parse(match[0]) as Record<string, string>;
  if (!Number.isFinite(Number(stats.input_i)) || !Number.isFinite(Number(stats.input_tp))) {
    throw new Error("无法测量响度，请检查音轨是否静音");
  }
  return stats;
}

/**
 * Executes the 3-bus mobile broadcast mastering pipeline + 2-pass linear loudnorm (-14 LUFS / -1.0 dBTP).
 */
export async function masterBroadcastAudio(options: {
  voiceBeats: VoicePlacement[];
  bgmWavPath: string;
  sfxDir: string;
  sfxEvents: SfxEvent[];
  totalDurationSec: number;
  outPath: string;
}): Promise<{ outPath: string; loudness: LoudnessMetrics }> {
  const dur = Math.max(2, options.totalDurationSec);
  await mkdir(path.dirname(options.outPath), { recursive: true });

  // Collect only existing audible SFX cues.
  const activeSfx: Array<{ path: string; atSec: number; gainDb: number }> = [];
  for (const ev of options.sfxEvents) {
    if (ev.cue === "none") continue;
    const p = path.join(options.sfxDir, `${ev.cue}.wav`);
    const ok = await stat(p).then((s) => s.size > 512).catch(() => false);
    const gainDb = ev.gainDb ?? (SFX_GAINS_DB as Record<string, number | undefined>)[ev.cue];
    if (ok && gainDb !== undefined) activeSfx.push({ path: p, atSec: Math.max(0, ev.atSec), gainDb });
  }

  const inputs: string[] = [];
  const fc: string[] = [];

  // Inputs 0..V-1: Voice beats placed accurately on the timeline with adelay.
  const vCount = options.voiceBeats.length;
  for (let i = 0; i < vCount; i++) {
    const vb = options.voiceBeats[i]!;
    inputs.push("-i", vb.wavPath);
    const delayMs = Math.max(0, Math.round(vb.startSec * 1000));
    fc.push(`[${i}:a]aresample=48000,aformat=sample_rates=48000:channel_layouts=mono,adelay=${delayMs},apad=whole_dur=${dur.toFixed(3)}[v${i}]`);
  }

  // Input V: Section-assembled stereo BGM.
  const bgmIdx = vCount;
  inputs.push("-i", options.bgmWavPath);

  // Inputs V+1..: Micro-SFX events.
  const sfxLabels: string[] = [];
  for (let j = 0; j < activeSfx.length; j++) {
    const idx = bgmIdx + 1 + j;
    const s = activeSfx[j]!;
    inputs.push("-i", s.path);
    const delayMs = Math.max(0, Math.round(s.atSec * 1000));
    fc.push(
      `[${idx}:a]aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo,` +
        `volume=${s.gainDb}dB,adelay=${delayMs}|${delayMs},apad=whole_dur=${dur.toFixed(3)}[sx${j}]`,
    );
    sfxLabels.push(`[sx${j}]`);
  }

  // Bus 1: Natural Broadcast Voice Chain (gentle HPF + de-mud + warm presence + light 1.8:1 comp to preserve human LRA 4.5-6.5 LU)
  const voiceJoin = vCount === 1
    ? "[v0]"
    : `${Array.from({ length: vCount }, (_, i) => `[v${i}]`).join("")}amix=inputs=${vCount}:duration=first:dropout_transition=0:normalize=0`;
  fc.push(
    `${voiceJoin},` +
      `highpass=f=75:p=2,` +
      `equalizer=f=220:t=q:w=1.2:g=-1.8,` +
      `equalizer=f=3000:t=q:w=1.1:g=1.4,` +
      `deesser=i=0.25:m=0.45:f=0.5:s=o,` +
      `acompressor=threshold=-15dB:ratio=1.8:attack=15:release=180:makeup=1.5dB,` +
      `pan=stereo|c0=c0|c1=c0,asplit=2[voice_dry][voice_key]`,
  );

  // Bus 2: BGM Vocal Pocket Carving (300Hz–3.5kHz dip) + Smooth Sidechain Ducking
  fc.push(
    `[${bgmIdx}:a]aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:${dur.toFixed(3)},` +
      `highpass=f=60:p=2,` +
      `equalizer=f=1100:t=q:w=0.65:g=-4.5,` +
      `equalizer=f=3000:t=q:w=1.0:g=-3.0,` +
      `volume=-11dB[bgm_carved]`,
  );
  fc.push(`[bgm_carved][voice_key]sidechaincompress=threshold=0.015:ratio=4.5:attack=25:release=320:knee=4[bgm_ducked]`);

  // Bus 3: Unducked Micro-SFX Bus -> Sum all 3 buses into pre-master stereo WAV.
  if (sfxLabels.length === 1) {
    fc.push(`${sfxLabels[0]}highpass=f=45[sfx_bus]`);
    fc.push(`[voice_dry][bgm_ducked][sfx_bus]amix=inputs=3:duration=first:dropout_transition=0:normalize=0,atrim=0:${dur.toFixed(3)}[premaster]`);
  } else if (sfxLabels.length > 1) {
    fc.push(`${sfxLabels.join("")}amix=inputs=${sfxLabels.length}:duration=first:dropout_transition=0:normalize=0,highpass=f=45[sfx_bus]`);
    fc.push(`[voice_dry][bgm_ducked][sfx_bus]amix=inputs=3:duration=first:dropout_transition=0:normalize=0,atrim=0:${dur.toFixed(3)}[premaster]`);
  } else {
    fc.push(`[voice_dry][bgm_ducked]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,atrim=0:${dur.toFixed(3)}[premaster]`);
  }

  const premasterWav = `${options.outPath}.premaster.wav`;
  try {
    // Render 3-bus premaster stereo WAV once.
    await runCmd("ffmpeg", [
      "-y", "-loglevel", "error", ...inputs,
      "-filter_complex", fc.join(";"),
      "-map", "[premaster]", "-ar", "48000", "-c:a", "pcm_f32le", premasterWav,
    ]);

    // Pass 1: Measure true integrated loudness, true peak, LRA, threshold & offset.
    const stats = await measureLoudness(premasterWav);

    // Pass 2: Normalize, limit and encode. Measure the decoded AAC because encoding changes peaks.
    const loudnormFilter = `loudnorm=I=-14:TP=-1.0:LRA=7:measured_I=${stats.input_i}:measured_TP=${stats.input_tp}:measured_LRA=${stats.input_lra}:measured_thresh=${stats.input_thresh}:offset=${stats.target_offset}:linear=true:print_format=summary`;
    const aacCodec = process.platform === "darwin" ? "aac_at" : "aac";

    await runCmd("ffmpeg", [
      "-y", "-loglevel", "error", "-i", premasterWav,
      "-af", `${loudnormFilter},alimiter=limit=0.89:attack=2:release=40:level=false`,
      "-ar", "48000", "-ac", "2", "-c:a", aacCodec, "-b:a", "192k", options.outPath,
    ]);

    const encoded = await measureLoudness(options.outPath);
    return {
      outPath: options.outPath,
      loudness: {
        inputI: Number(stats.input_i),
        inputTp: Number(stats.input_tp),
        inputLra: Number(stats.input_lra),
        outputI: Number(encoded.input_i),
        outputTp: Number(encoded.input_tp),
        targetI: -14,
        targetTp: -1.0,
      },
    };
  } finally {
    await rm(premasterWav, { force: true });
  }
}
