// 3-Voice 15-Second Blind-Test Audition Generator for 「AI 早报」.
// Synthesizes the SAME lively conversational tech-news clip across 3 distinct hosts using the active TTS
// provider (`volcengine` Doubao Seed-TTS 2.0, `minimax` Speech-2.8-HD, or upgraded `elevenlabs` eleven_v3),
// masters each cleanly at -14 LUFS with ZERO WSOLA atempo distortion, and optionally sends playable MP3 tracks
// straight to the owner's Telegram for mobile blind listening.
//
// Usage:
//   npm run wechat-video:audition -- [--provider auto|volcengine|minimax|elevenlabs] [--send-telegram]
//     [--out-dir ~/Movies/e-acc-daily/_audition] [--voices id1,id2,id3]
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { synthesizeWithElevenLabs } from "./wechat-video-elevenlabs.ts";
import {
  resolveHybridTtsProvider,
  synthesizeWithArkSeedAudio,
  synthesizeWithMiniMax,
  synthesizeWithVolcengine,
  type CnTtsBeatInput,
  type HybridTtsProvider,
} from "./wechat-video-tts-cn.ts";
import { sendTelegramDirect } from "./wechat-video-notify.ts";

const expand = (p: string) => path.resolve(p.replace(/^~(?=\/|$)/, homedir()));
const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const hasFlag = (name: string) => process.argv.includes(name);

interface VoiceCandidate {
  slot: "A" | "B" | "C";
  voiceId: string;
  label: string;
  envHint: string;
}

const DEFAULT_CANDIDATES: Record<HybridTtsProvider, VoiceCandidate[]> = {
  "ark-seed-audio": [
    { slot: "A", voiceId: "clone", label: "本人音色克隆（参考 voice-ref-2.wav）", envHint: "VOLCENGINE_ARK_AUDIO_PRESET=clone" },
    { slot: "B", voiceId: "tech_male", label: "Seed Audio 1.5 · 松弛锐利科技男声", envHint: "VOLCENGINE_ARK_AUDIO_PRESET=tech_male" },
    { slot: "C", voiceId: "tech_female", label: "Seed Audio 1.5 · 干脆利落科技女声", envHint: "VOLCENGINE_ARK_AUDIO_PRESET=tech_female" },
  ],
  volcengine: [
    { slot: "A", voiceId: "zh_male_m191_uranus_bigtts", label: "云舟 2.0 · 松弛科技男声", envHint: "VOLCENGINE_TTS_SPEAKER=zh_male_m191_uranus_bigtts" },
    { slot: "B", voiceId: "zh_female_vv_uranus_bigtts", label: "Vivi 2.0 · 灵动科技女声", envHint: "VOLCENGINE_TTS_SPEAKER=zh_female_vv_uranus_bigtts" },
    { slot: "C", voiceId: "zh_female_xiaohe_uranus_bigtts", label: "小何 2.0 · 干脆锐利女声", envHint: "VOLCENGINE_TTS_SPEAKER=zh_female_xiaohe_uranus_bigtts" },
  ],
  minimax: [
    { slot: "A", voiceId: "male-qn-jingying", label: "精英青年 · 锐利科技男声", envHint: "MINIMAX_VOICE_ID=male-qn-jingying" },
    { slot: "B", voiceId: "male-qn-qingse", label: "清爽青年 · 松弛朋友男声", envHint: "MINIMAX_VOICE_ID=male-qn-qingse" },
    { slot: "C", voiceId: "female-yujie", label: "干练御姐 · 利落科技女声", envHint: "MINIMAX_VOICE_ID=female-yujie" },
  ],
  elevenlabs: [
    { slot: "A", voiceId: "lkK6X9yp6sIA3vecwS2p", label: "侯小猴 · 北京话热情男声", envHint: "ELEVENLABS_VOICE_ID=lkK6X9yp6sIA3vecwS2p" },
    { slot: "B", voiceId: "LjBeyznFen1k3zaKo7qS", label: "Newzhen · 标准普通话明快男声", envHint: "ELEVENLABS_VOICE_ID=LjBeyznFen1k3zaKo7qS" },
    { slot: "C", voiceId: "ByhETIclHirOlWnWKhHc", label: "ShanShan · 北京话活力女声", envHint: "ELEVENLABS_VOICE_ID=ByhETIclHirOlWnWKhHc" },
  ],
};

// Lively 15-second conversational tech-news sample (hook + contrast + English code-switching + closing question).
const AUDITION_BEATS: CnTtsBeatInput[] = [
  {
    id: "hook",
    narrationDisplay: "视频生成一秒一分钱，对手还怎么打？",
    narrationSpoken: "视频生成一秒一分钱，对手还怎么打？",
    pronunciationHints: [],
    emotion: "hook_punch",
    pace: "fast",
  },
  {
    id: "body",
    narrationDisplay: "一边是 Google 放出 Nano Banana 3，图像能直接拆图层；另一边呢，价格直接压到底线。",
    narrationSpoken: "一边是 Google 放出 Nano Banana 3，图像能直接拆图层；另一边呢，价格直接压到底线。",
    pronunciationHints: [],
    emotion: "conversational",
    pace: "medium",
  },
  {
    id: "cta",
    narrationDisplay: "说白了，今年拼的已经不是谁能做出来，而是谁更便宜、更好用。你更看重能力，还是成本？",
    narrationSpoken: "说白了，今年拼的已经不是谁能做出来，而是谁更便宜、更好用。你更看重能力，还是成本？",
    pronunciationHints: [],
    emotion: "warm_cta",
    pace: "medium",
  },
];

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    child.stderr.on("data", (d: Buffer) => { err = (err + d.toString()).slice(-2000); });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${err}`))));
  });
}

async function joinAndMasterAuditionMp3(wavPaths: string[], outMp3: string): Promise<void> {
  // Concatenate beats with natural 220ms conversational breaths, gentle broadcast EQ/1.8:1 comp, and -14 LUFS norm (ZERO atempo!).
  const inputs: string[] = [];
  const fc: string[] = [];
  for (let i = 0; i < wavPaths.length; i++) {
    inputs.push("-i", wavPaths[i]!);
    const padSec = i === wavPaths.length - 1 ? 0.35 : 0.22;
    fc.push(`[${i}:a]aresample=48000,aformat=sample_rates=48000:channel_layouts=mono,apad=pad_dur=${padSec}[b${i}]`);
  }
  const concatIn = wavPaths.map((_, i) => `[b${i}]`).join("");
  fc.push(
    `${concatIn}concat=n=${wavPaths.length}:v=0:a=1,` +
      `highpass=f=75:p=2,equalizer=f=220:t=q:w=1.2:g=-1.8,equalizer=f=3000:t=q:w=1.1:g=1.4,` +
      `acompressor=threshold=-15dB:ratio=1.8:attack=15:release=180:makeup=1.5dB,` +
      `loudnorm=I=-14:TP=-1.0:LRA=7[out]`,
  );
  await runFfmpeg([
    "-y", "-loglevel", "error",
    ...inputs,
    "-filter_complex", fc.join(";"),
    "-map", "[out]",
    "-c:a", "libmp3lame", "-b:a", "192k", "-ar", "44100",
    outMp3,
  ]);
}

async function sendTelegramAudio(mp3Path: string, title: string, performer: string, caption: string): Promise<void> {
  const token = (process.env.TELEGRAM_BOT_TOKEN ?? "").trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID ?? "").trim();
  if (!token || !chatId) throw new Error("TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are required for --send-telegram");
  const bytes = await readFile(mp3Path);
  const form = new FormData();
  form.append("chat_id", chatId);
  form.append("audio", new Blob([bytes], { type: "audio/mpeg" }), path.basename(mp3Path));
  form.append("title", title);
  form.append("performer", performer);
  form.append("caption", caption.slice(0, 1000));
  const res = await fetch(`https://api.telegram.org/bot${token}/sendAudio`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(45_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Telegram sendAudio HTTP ${res.status}: ${body.slice(0, 240)}`);
  }
}

async function main(): Promise<void> {
  const providerArg = arg("--provider")?.trim().toLowerCase();
  const provider: HybridTtsProvider =
    providerArg === "ark-seed-audio" || providerArg === "seed-audio" || providerArg === "ark" ? "ark-seed-audio"
      : providerArg === "volcengine" || providerArg === "doubao" ? "volcengine"
        : providerArg === "minimax" ? "minimax"
          : providerArg === "elevenlabs" ? "elevenlabs"
            : resolveHybridTtsProvider();

  const outDir = expand(arg("--out-dir") ?? path.join(homedir(), "Movies", "e-acc-daily", "_audition", provider));
  await mkdir(outDir, { recursive: true });
  const refAudioArg = arg("--ref-audio") ?? process.env.VOICE_REF_AUDIO;
  const refAudioLocal = refAudioArg ? expand(refAudioArg) : null;

  const customIds = arg("--voices")?.split(",").map((s) => s.trim()).filter(Boolean);
  const baseCandidates = DEFAULT_CANDIDATES[provider];
  const candidates: VoiceCandidate[] = customIds?.length
    ? customIds.slice(0, 3).map((id, idx) => ({
        slot: (["A", "B", "C"] as const)[idx]!,
        voiceId: id,
        label: `自定义音色 ${(["A", "B", "C"] as const)[idx]} (${id})`,
        envHint: provider === "ark-seed-audio"
          ? `VOLCENGINE_ARK_AUDIO_PRESET=${id}`
          : provider === "volcengine"
            ? `VOLCENGINE_TTS_SPEAKER=${id}`
            : provider === "minimax"
              ? `MINIMAX_VOICE_ID=${id}`
              : `ELEVENLABS_VOICE_ID=${id}`,
      }))
    : baseCandidates;

  const sendTg = hasFlag("--send-telegram");
  console.log(`🎙️ 生成 3 版 15 秒人声盲听对比（引擎：${provider}，目录：${outDir}）…`);

  // For Seed Audio 1.5, synthesize the entire 15s monologue in ONE continuous pass so intonation flows like a real host!
  const arkSinglePassBeat: CnTtsBeatInput = {
    id: "monologue",
    narrationDisplay: AUDITION_BEATS.map((b) => b.narrationDisplay).join(" "),
    narrationSpoken: AUDITION_BEATS.map((b) => b.narrationSpoken).join(" "),
    pronunciationHints: [],
    emotion: "conversational",
    pace: "fast",
  };

  const produced: Array<{ candidate: VoiceCandidate; mp3Path: string; totalSec: number }> = [];
  for (const cand of candidates) {
    const workDir = path.join(outDir, `work-${cand.slot}`);
    await rm(workDir, { recursive: true, force: true });
    await mkdir(workDir, { recursive: true });

    let beatWavs: string[] = [];
    let totalSec = 0;
    if (provider === "ark-seed-audio") {
      const res = await synthesizeWithArkSeedAudio({
        beats: [arkSinglePassBeat],
        outDir: workDir,
        preset: cand.voiceId,
        refAudioPath: cand.voiceId === "clone" ? refAudioLocal : null,
      });
      beatWavs = [res.beats.monologue!.wavPath];
      totalSec = res.beats.monologue!.durationSec;
    } else if (provider === "volcengine") {
      const res = await synthesizeWithVolcengine({ beats: AUDITION_BEATS, outDir: workDir, speaker: cand.voiceId, tempo: 1.0 });
      beatWavs = AUDITION_BEATS.map((b) => res.beats[b.id]!.wavPath);
      totalSec = AUDITION_BEATS.reduce((s, b) => s + res.beats[b.id]!.durationSec, 0);
    } else if (provider === "minimax") {
      const res = await synthesizeWithMiniMax({ beats: AUDITION_BEATS, outDir: workDir, voiceId: cand.voiceId, tempo: 1.0 });
      beatWavs = AUDITION_BEATS.map((b) => res.beats[b.id]!.wavPath);
      totalSec = AUDITION_BEATS.reduce((s, b) => s + res.beats[b.id]!.durationSec, 0);
    } else {
      const res = await synthesizeWithElevenLabs({ beats: AUDITION_BEATS, outDir: workDir, voiceId: cand.voiceId, tempo: 1.0 });
      beatWavs = AUDITION_BEATS.map((b) => res.beats[b.id]!.wavPath);
      totalSec = AUDITION_BEATS.reduce((s, b) => s + res.beats[b.id]!.durationSec, 0);
    }

    const mp3Path = path.join(outDir, `audition-${provider}-${cand.slot}.mp3`);
    await joinAndMasterAuditionMp3(beatWavs, mp3Path);
    produced.push({ candidate: cand, mp3Path, totalSec });
    console.log(`  ✅ 试听 ${cand.slot}（${cand.label}，${totalSec.toFixed(1)}s）→ ${mp3Path}`);
  }

  await writeFile(
    path.join(outDir, "manifest.json"),
    JSON.stringify({ provider, generatedAt: new Date().toISOString(), samples: produced }, null, 2) + "\n",
    "utf8",
  );

  if (sendTg) {
    const providerTitle =
      provider === "ark-seed-audio" ? "火山方舟 Seed Audio 1.5"
        : provider === "volcengine" ? "火山豆包 Seed-TTS 2.0"
          : provider === "minimax" ? "MiniMax Speech-2.8-HD"
            : "ElevenLabs eleven_v3（去机械感升级版）";
    for (const item of produced) {
      await sendTelegramAudio(
        item.mp3Path,
        `试听 ${item.candidate.slot} · ${item.candidate.label}`,
        providerTitle,
        `🎧 试听 ${item.candidate.slot}｜${item.candidate.label}\n引擎：${providerTitle}（零 atempo 加速、保留自然呼吸与动态起伏）\n锁定配置：${item.candidate.envHint}`,
      );
    }
    await sendTelegramDirect({
      text: [
        `🎙️ 以上 3 段为【${providerTitle}】15 秒同文案盲听试听（均已去掉 1.14x WSOLA 加速和粗暴切气口）：`,
        ...produced.map((p) => `• 试听 ${p.candidate.slot}：${p.candidate.label}（${p.totalSec.toFixed(1)}s）`),
        "",
        "直接回复我你选 A / B / C，或提供火山豆包 / MiniMax API Key，我马上再出原生中文天花板 3 版试听并锁死为默认音色！",
      ].join("\n"),
    });
    console.log("📨 已发送 3 条试听音频到 Telegram！");
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(`wechat-video-voice-audition: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
