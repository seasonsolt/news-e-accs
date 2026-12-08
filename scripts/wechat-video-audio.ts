// Mobile Broadcast Audio Mastering Engine (FFmpeg 8.0.1+) & HyperFrames Track-0 B-Roll Loop Extender.
// Implements 3-bus broadcast mixing (Voice EQ/De-ess/Comp + BGM Vocal-Pocket EQ Carve & Smooth Sidechain +
// Sample-Accurate Unducked Micro-SFX Bus) + 2-Pass Linear Loudnorm (-14 LUFS, -1.0 dBTP, LRA 7).
import { spawn } from "node:child_process";
import { mkdir, rm, stat } from "node:fs/promises";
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
  cue: SfxCue;
  atSec: number;
}

export interface LoudnessMetrics {
  inputI: number;
  inputTp: number;
  inputLra: number;
  targetI: number;
  targetTp: number;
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
    if (ok) activeSfx.push({ path: p, atSec: Math.max(0, ev.atSec), gainDb: SFX_GAINS_DB[ev.cue] });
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

  // Bus 1: Broadcast Voice Chain (HPF 85Hz -> De-mud 240Hz -> Presence +2.5dB@3.2kHz -> Air -> De-esser -> 3:1 Comp)
  const voiceJoin = vCount === 1
    ? "[v0]"
    : `${Array.from({ length: vCount }, (_, i) => `[v${i}]`).join("")}amix=inputs=${vCount}:duration=first:dropout_transition=0:normalize=0`;
  fc.push(
    `${voiceJoin},` +
      `highpass=f=85:p=2,` +
      `equalizer=f=240:t=q:w=1.2:g=-2.5,` +
      `equalizer=f=3200:t=q:w=1.0:g=2.5,` +
      `treble=g=1.5:f=10000,` +
      `deesser=i=0.35:m=0.45:f=0.5:s=o,` +
      `acompressor=threshold=-18dB:ratio=3:attack=8:release=120:makeup=2.5dB,` +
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
    const pass1 = await runCmd("ffmpeg", [
      "-y", "-i", premasterWav,
      "-af", "loudnorm=I=-14:TP=-1.0:LRA=7:print_format=json",
      "-f", "null", "-",
    ]);
    const jsonMatch = pass1.stderr.match(/\{\s*"input_i"[\s\S]*?\}/);
    const stats = jsonMatch ? (JSON.parse(jsonMatch[0]) as Record<string, string>) : null;

    // Pass 2: True linear broadcast loudnorm + gentle safety true-peak limiter -> 48kHz AAC 192k.
    const loudnormFilter = stats && Number.isFinite(Number(stats.input_i))
      ? `loudnorm=I=-14:TP=-1.0:LRA=7:measured_I=${stats.input_i}:measured_TP=${stats.input_tp}:measured_LRA=${stats.input_lra}:measured_thresh=${stats.input_thresh}:offset=${stats.target_offset}:linear=true:print_format=summary`
      : "loudnorm=I=-14:TP=-1.0:LRA=7";
    const aacCodec = process.platform === "darwin" ? "aac_at" : "aac";

    await runCmd("ffmpeg", [
      "-y", "-loglevel", "error", "-i", premasterWav,
      "-af", `${loudnormFilter},alimiter=limit=0.89:attack=2:release=40:level=false`,
      "-ar", "48000", "-ac", "2", "-c:a", aacCodec, "-b:a", "192k", options.outPath,
    ]);

    return {
      outPath: options.outPath,
      loudness: {
        inputI: Number(stats?.input_i ?? -14),
        inputTp: Number(stats?.input_tp ?? -1.0),
        inputLra: Number(stats?.input_lra ?? 7),
        targetI: -14,
        targetTp: -1.0,
      },
    };
  } finally {
    await rm(premasterWav, { force: true });
  }
}
