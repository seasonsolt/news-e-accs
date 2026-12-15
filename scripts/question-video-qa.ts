// Automated per-beat visual QA for the rendered 「AI 一问」 masters (the daily news video has scripts/wechat-video-qa.ts).
//   - Picks representative keyframes (the question @0.5s, the first turn, one explain beat, the answer, the
//     takeaway, then spread beat midpoints) across the 9:16 master, plus 3 landscape frames when the native
//     16:9 master exists.
//   - Flags broken frames (all-black / all-white / near-flat: max channel stdev < 6.0) and broken covers via sharp stats.
//   - Stitches a labeled three-column `qa-contact-sheet.jpg` (~1800 px wide) and writes `qa-visual.json`.
//
// Usage (standalone):
//   node scripts/question-video-qa.ts --dir ~/Movies/e-acc-yiwen/2026-12-15
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { WECHAT_VIDEO_LIMITS, type BeatSection, type BeatTiming } from "@aihot/contracts/question-video";

const BLANK_STDEV_THRESHOLD = 6.0;
const SHEET_COLS = 3;
const TILE_W = 600;
const LABEL_H = 56;
const tileHeight = (aspect: "9:16" | "16:9") => (aspect === "9:16" ? 760 : LABEL_H + 338 + 24);

export interface VisualQaBeat {
  id: string;
  /** The renderer always passes it; key moments and the turn check need it. */
  section?: BeatSection;
  type: string;
  start: number;
  end: number;
}

export interface VisualQaInput {
  outDir: string;
  video916: string;
  video169?: string | null;
  durationSec: number;
  beats: VisualQaBeat[];
  covers?: string[];
}

export interface VisualQaFrame {
  path: string;
  aspect: "9:16" | "16:9";
  timeSec: number;
  label: string;
  meanLuma: number;
  maxStdev: number;
  blank: boolean;
}

export interface VisualQaResult {
  ok: boolean;
  frameCount: number;
  blankFrames: number;
  issues: string[];
  contactSheetPath: string;
  framesDir: string;
  frames: VisualQaFrame[];
  covers: Array<{ path: string; maxStdev: number; blank: boolean }>;
}

/**
 * Use the final voice edit. The question counts until its last word is heard (its lead-in included, the pause
 * after it not); the turn counts from its cut, the pause before it included, as the storyboard audit counts it.
 */
export function reviewPacing(beats: ReadonlyArray<BeatTiming & { section?: BeatSection }>, durationSec: number) {
  const { hookWarnMaxSec, turnByMaxSec, targetMinSec, targetMaxSec, pacingWarnMaxSec } = WECHAT_VIDEO_LIMITS;
  const hookSec = beats[0]?.audioEnd ?? 0;
  const turnAtSec = beats.find((b) => b.section === "turn")?.start ?? null;
  const warnings: string[] = [];
  if (hookSec > hookWarnMaxSec) warnings.push(`开场问题实测 ${hookSec.toFixed(2)} 秒才问完，超过 ${hookWarnMaxSec} 秒。问题只留一句，背景和数字放到后面。`);
  if (turnAtSec !== null && turnAtSec > turnByMaxSec) {
    warnings.push(`转折在 ${turnAtSec.toFixed(1)} 秒才开始，晚于 ${turnByMaxSec} 秒。压短问题和直觉答案。`);
  }
  const longest = beats.slice(1).sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
  const trim = longest ? `先看 ${longest.beatId}（${longest.start.toFixed(1)} 秒起，长 ${(longest.end - longest.start).toFixed(1)} 秒）。` : "";
  const note = durationSec > targetMaxSec
    ? `全片 ${durationSec.toFixed(1)} 秒，建议精简 ${Math.ceil(durationSec - targetMaxSec)} 秒。${trim}`
    : durationSec < targetMinSec ? "低于目标时长，检查是否漏段。" : "";
  if (durationSec > pacingWarnMaxSec) warnings.push(note);
  return { hookSec, turnAtSec, durationSec, note, warnings };
}

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d: Buffer) => { err = (err + d.toString()).slice(-2000); });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${err}`))));
  });
}

function fmtTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${String(m).padStart(2, "0")}:${s.toFixed(1).padStart(4, "0")}`;
}

function escapeXml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

const mid = (b: VisualQaBeat) => (b.start + b.end) / 2;

/**
 * Chooses `count` representative moments: the question (the first beat) at 0.5 s, then the first turn, one
 * explain beat (a mechanism or a number first), the answer and the takeaway, then evenly spread beat midpoints.
 */
export function pickKeyMoments(beats: VisualQaBeat[], durationSec: number, count: number): Array<{ t: number; label: string }> {
  if (!beats.length || count <= 0) return [];
  const clamp = (t: number) => Math.max(0.2, Math.min(Math.max(0.3, durationSec - 0.25), t));
  const picks = new Map<string, { t: number; label: string }>();
  const question = beats[0]!;
  picks.set(question.id, { t: clamp(Math.min(0.5, question.end - 0.05)), label: `${question.id} (question)` });
  const explains = beats.filter((b) => b.section === "explain");
  const keyBeats = [
    beats.find((b) => b.section === "turn"),
    explains.find((b) => b.type === "mechanism_steps" || b.type === "number_reveal") ?? explains[0],
    beats.find((b) => b.section === "answer"),
    beats.find((b) => b.section === "takeaway"),
  ];
  for (const b of keyBeats) {
    if (!b || picks.has(b.id) || picks.size >= count) continue;
    picks.set(b.id, { t: clamp(mid(b)), label: `${b.id} (${b.section})` });
  }

  const rest = beats.filter((b) => !picks.has(b.id));
  const need = count - picks.size;
  if (need > 0 && rest.length) {
    for (let i = 0; i < need; i++) {
      const idx = rest.length === 1 ? 0 : Math.round((i * (rest.length - 1)) / Math.max(1, need - 1));
      const b = rest[Math.min(rest.length - 1, idx)]!;
      if (!picks.has(b.id)) picks.set(b.id, { t: clamp(mid(b)), label: b.id });
    }
  }
  // Fill the widest unsampled interval first so a short cut isn't sampled mostly at the start.
  while (picks.size < count) {
    const times = [0, ...[...picks.values()].map((p) => p.t).sort((a, b) => a - b), durationSec];
    let gap = 0;
    let t = 0;
    for (let i = 1; i < times.length; i++) {
      const width = times[i]! - times[i - 1]!;
      if (width <= gap) continue;
      gap = width;
      t = clamp(times[i - 1]! + width / 2);
    }
    if (gap < 0.6 || picks.has(`t${t.toFixed(2)}`)) break;
    picks.set(`t${t.toFixed(2)}`, { t, label: "sample" });
  }
  return [...picks.values()].sort((a, b) => a.t - b.t).slice(0, count);
}

async function frameStats(file: string): Promise<{ meanLuma: number; maxStdev: number }> {
  const st = await sharp(file).stats();
  const rgb = st.channels.slice(0, 3);
  const maxStdev = Math.max(...rgb.map((c) => c.stdev));
  const meanLuma = rgb.length >= 3 ? 0.2126 * rgb[0]!.mean + 0.7152 * rgb[1]!.mean + 0.0722 * rgb[2]!.mean : rgb[0]!.mean;
  return { meanLuma: Number(meanLuma.toFixed(1)), maxStdev: Number(maxStdev.toFixed(2)) };
}

async function extractFrame(video: string, t: number, target: string): Promise<void> {
  await runFfmpeg(["-y", "-loglevel", "error", "-ss", t.toFixed(3), "-i", video, "-frames:v", "1", "-q:v", "3", target]);
}

async function buildTile(frame: VisualQaFrame): Promise<Buffer> {
  const tileH = tileHeight(frame.aspect);
  const imgArea = { w: TILE_W, h: tileH - LABEL_H };
  const img = await sharp(frame.path)
    .resize(imgArea.w - 16, imgArea.h - 16, { fit: "contain", background: { r: 18, g: 18, b: 22, alpha: 1 } })
    .toBuffer();
  const status = frame.blank ? "BLANK" : "OK";
  const color = frame.blank ? "#ff5d5d" : "#7ee2a8";
  const label = `${frame.aspect} · ${fmtTime(frame.timeSec)} · ${frame.label}`;
  const svg = Buffer.from(
    `<svg width="${TILE_W}" height="${LABEL_H}" xmlns="http://www.w3.org/2000/svg">` +
      `<rect width="100%" height="100%" fill="#101014"/>` +
      `<text x="16" y="36" font-family="Helvetica, Arial, sans-serif" font-size="22" fill="#f2f2f2">${escapeXml(label.slice(0, 46))}</text>` +
      `<text x="${TILE_W - 16}" y="36" text-anchor="end" font-family="Helvetica, Arial, sans-serif" font-size="22" font-weight="bold" fill="${color}">${status}</text>` +
      `</svg>`,
  );
  return sharp({ create: { width: TILE_W, height: tileH, channels: 3, background: { r: 18, g: 18, b: 22 } } })
    .composite([
      { input: svg, top: 0, left: 0 },
      { input: img, top: LABEL_H + 8, left: 8 },
    ])
    .jpeg({ quality: 88 })
    .toBuffer();
}

/** Runs the full visual QA pass and writes `qa-frames/`, `qa-contact-sheet.jpg`, and `qa-visual.json` into outDir. */
export async function runVisualQa(input: VisualQaInput): Promise<VisualQaResult> {
  const framesDir = path.join(input.outDir, "qa-frames");
  await rm(framesDir, { recursive: true, force: true });
  await mkdir(framesDir, { recursive: true });

  const hasLandscape = Boolean(input.video169) && await stat(input.video169!).then((s) => s.size > 50_000).catch(() => false);
  const portraitCount = Math.max(input.beats.length, hasLandscape ? 6 : 9);
  const plan: Array<{ video: string; aspect: "9:16" | "16:9"; t: number; label: string }> = [
    ...pickKeyMoments(input.beats, input.durationSec, portraitCount).map((m) => ({ video: input.video916, aspect: "9:16" as const, ...m })),
  ];
  if (hasLandscape) {
    const question = input.beats[0];
    const answer = input.beats.find((b) => b.section === "answer");
    const takeaway = input.beats.find((b) => b.section === "takeaway");
    const landscape = [
      question ? { t: Math.min(0.5, Math.max(0.2, question.end - 0.05)), label: `${question.id} (question)` } : null,
      answer ? { t: mid(answer), label: `${answer.id} (answer)` } : null,
      takeaway ? { t: mid(takeaway), label: `${takeaway.id} (takeaway)` } : null,
    ].filter((x): x is { t: number; label: string } => Boolean(x));
    while (landscape.length < 3) landscape.push({ t: (input.durationSec * (landscape.length + 1)) / 4, label: "sample" });
    for (const m of landscape.slice(0, 3)) plan.push({ video: input.video169!, aspect: "16:9", t: Math.min(m.t, Math.max(0.3, input.durationSec - 0.25)), label: m.label });
  }

  const frames: VisualQaFrame[] = [];
  const issues: string[] = [];
  for (let i = 0; i < plan.length; i++) {
    const p = plan[i]!;
    const target = path.join(framesDir, `${String(i + 1).padStart(2, "0")}-${p.aspect === "9:16" ? "9x16" : "16x9"}-${p.t.toFixed(2)}s.jpg`);
    try {
      await extractFrame(p.video, p.t, target);
      const s = await frameStats(target);
      const blank = s.maxStdev < BLANK_STDEV_THRESHOLD;
      frames.push({ path: target, aspect: p.aspect, timeSec: Number(p.t.toFixed(2)), label: p.label, meanLuma: s.meanLuma, maxStdev: s.maxStdev, blank });
      if (blank) {
        const tone = s.meanLuma < 20 ? "全黑" : s.meanLuma > 235 ? "全白" : "近乎纯色";
        issues.push(`${p.aspect} ${fmtTime(p.t)}（${p.label}）画面${tone}（stdev ${s.maxStdev}）`);
      }
    } catch (err) {
      issues.push(`${p.aspect} ${fmtTime(p.t)}（${p.label}）抽帧失败：${err instanceof Error ? err.message.slice(0, 120) : String(err)}`);
    }
  }

  const covers: VisualQaResult["covers"] = [];
  for (const cover of input.covers ?? []) {
    const exists = await stat(cover).then((s) => s.size > 512).catch(() => false);
    if (!exists) {
      issues.push(`封面缺失：${path.basename(cover)}`);
      continue;
    }
    const s = await frameStats(cover);
    const blank = s.maxStdev < BLANK_STDEV_THRESHOLD;
    covers.push({ path: cover, maxStdev: s.maxStdev, blank });
    if (blank) issues.push(`封面 ${path.basename(cover)} 近乎纯色（stdev ${s.maxStdev}）`);
  }

  const contactSheetPath = path.join(input.outDir, "qa-contact-sheet.jpg");
  if (frames.length) {
    const tiles = await Promise.all(frames.map((f) => buildTile(f)));
    const rowCount = Math.ceil(tiles.length / SHEET_COLS);
    const rowHeights = Array.from({ length: rowCount }, (_, r) =>
      Math.max(...frames.slice(r * SHEET_COLS, r * SHEET_COLS + SHEET_COLS).map((f) => tileHeight(f.aspect))),
    );
    const rowTops = rowHeights.map((_, r) => rowHeights.slice(0, r).reduce((a, b) => a + b, 0));
    const sheetH = rowHeights.reduce((a, b) => a + b, 0);
    await sharp({ create: { width: TILE_W * SHEET_COLS, height: sheetH, channels: 3, background: { r: 10, g: 10, b: 12 } } })
      .composite(tiles.map((tile, i) => ({ input: tile, left: (i % SHEET_COLS) * TILE_W, top: rowTops[Math.floor(i / SHEET_COLS)]! })))
      .jpeg({ quality: 84 })
      .toFile(contactSheetPath);
  }

  const blankFrames = frames.filter((f) => f.blank).length;
  if (frames.length < plan.length) issues.push(`仅成功抽取 ${frames.length}/${plan.length} 帧`);
  const result: VisualQaResult = {
    ok: issues.length === 0,
    frameCount: frames.length,
    blankFrames,
    issues,
    contactSheetPath,
    framesDir,
    frames,
    covers,
  };
  await writeFile(path.join(input.outDir, "qa-visual.json"), JSON.stringify(result, null, 2) + "\n", "utf8");
  return result;
}

async function main(): Promise<void> {
  const at = process.argv.indexOf("--dir");
  const dirArg = at > 0 ? process.argv[at + 1] : undefined;
  if (!dirArg) {
    console.error("Usage: node scripts/question-video-qa.ts --dir <render-out-dir>");
    process.exit(1);
  }
  const dir = path.resolve(dirArg.replace(/^~(?=\/|$)/, homedir()));
  const metrics = JSON.parse(await readFile(path.join(dir, "metrics.json"), "utf8")) as {
    date?: string;
    durationSec?: number;
    timeline?: Array<{ beatId: string; section: BeatSection; type: string; start: number; end: number }>;
  };
  if (!metrics.timeline?.length) {
    throw new Error(`${path.join(dir, "metrics.json")} 里没有逐拍时间线（timeline），这是旧格式的成片。请用当前格式的分镜重新渲染后再跑画面质检。`);
  }
  const date = metrics.date ?? path.basename(dir);
  const beats: VisualQaBeat[] = metrics.timeline.map((t) => ({ id: t.beatId, section: t.section, type: t.type, start: t.start, end: t.end }));
  const video169 = path.join(dir, `AI一问-${date}-16x9.mp4`);
  const result = await runVisualQa({
    outDir: dir,
    video916: path.join(dir, `AI一问-${date}.mp4`),
    video169,
    durationSec: metrics.durationSec ?? beats.at(-1)!.end,
    beats,
    covers: ["cover-9x16.png", "cover-3x4.png", ...(await stat(video169).catch(() => null) ? ["cover-16x9.png"] : [])].map((f) => path.join(dir, f)),
  });
  console.log(JSON.stringify({ ok: result.ok, frameCount: result.frameCount, blankFrames: result.blankFrames, issues: result.issues, contactSheetPath: result.contactSheetPath }, null, 2));
}

const isEntrypoint = Boolean(process.argv[1]) && path.resolve(process.argv[1]!) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main().catch((err) => {
    console.error(`question-video-qa: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
