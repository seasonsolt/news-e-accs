// Unattended Mac mini daily runner for 视频号 「AI 早报」:
//   07:00  e-acc.ai daily edition publishes
//   07:07  e-acc.ai worker auto-generates v2 storyboard + daily editorial plate
//   07:10  Mac mini launchd fires this script:
//          1) Polls GET /api/wechat-video/:date (up to 15 min) until 07:07 storyboard is ready
//          2) Renders 1080×1920 MP4 + dual covers via `--backend hybrid` (ElevenLabs, zero GPU) & `editorial_plate`
//          3) Uploads & saves draft or schedules 07:30 publish via Playwright persistent Channels profile
//             (strictly gated by check.txt / qaWarnings / qualityScore >= 85 & WECHAT_VIDEO_AUTOPUBLISH_ENABLED=true)
//          4) Sends Telegram / WeChat push on success, auth expiry, or any error
//          5) Prunes rendered date folders older than 14 days to protect Mac mini disk space
//
// Usage:
//   npm run wechat-video:daily -- [--date YYYY-MM-DD] [--schedule-time 07:30] [--mode publish|draft|dry-run]
//     [--backend hybrid|auto|ssh|colab] [--style editorial|obsidian] [--out-root ~/Movies/e-acc-daily]
//     [--no-wait] [--wait-minutes 15] [--keep-days 14] [--skip-publish] [--spec <path.json>] [--plate <path>] [--headed]
import { spawn } from "node:child_process";
import { readdir, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { addDays, calendarDate, isValidDate } from "@aihot/contracts/time";
import { SITE } from "@aihot/site";
import { notifyVideoEvent } from "./wechat-video-notify.ts";
import { EXIT_AUTH_REQUIRED } from "./wechat-video-publish.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");

const expand = (p: string) => path.resolve(p.replace(/^~(?=\/|$)/, homedir()));
const arg = (name: string) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : undefined;
};
const hasFlag = (name: string) => process.argv.includes(name);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fileExists(p: string): Promise<boolean> {
  return stat(p).then((s) => s.isFile() && s.size > 0).catch(() => false);
}

/** Streams a child process to current stdout/stderr while capturing a rolling tail log for alert notifications. */
function runSubprocess(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; maxTailChars?: number } = {},
): Promise<{ code: number; tail: string }> {
  return new Promise((resolve, reject) => {
    const maxTail = options.maxTailChars ?? 3200;
    let tail = "";
    const appendTail = (chunk: Buffer) => {
      tail += chunk.toString("utf8");
      if (tail.length > maxTail * 2) tail = tail.slice(-maxTail);
    };

    const child = spawn(command, args, {
      cwd: options.cwd ?? REPO_ROOT,
      env: options.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", (buf: Buffer) => {
      process.stdout.write(buf);
      appendTail(buf);
    });
    child.stderr?.on("data", (buf: Buffer) => {
      process.stderr.write(buf);
      appendTail(buf);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code: code ?? 1, tail: tail.slice(-maxTail).trim() });
    });
  });
}

/** Polls GET /api/wechat-video/:date until the 07:07 auto-storyboard is ready (200 OK). */
async function waitForStoryboard(
  base: string,
  date: string,
  token: string,
  waitMinutes: number,
  pollSec: number,
): Promise<void> {
  const url = `${base.replace(/\/$/, "")}/api/wechat-video/${date}`;
  const deadline = Date.now() + Math.max(1, waitMinutes) * 60_000;
  let attempt = 0;

  while (true) {
    attempt += 1;
    let status = 0;
    let detail = "";
    try {
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        signal: AbortSignal.timeout(20_000),
      });
      status = res.status;
      if (res.ok) {
        const body = (await res.json().catch(() => null)) as { beats?: unknown[]; storyboard?: { beats?: unknown[] } } | null;
        const beatCount = Array.isArray(body?.beats)
          ? body.beats.length
          : Array.isArray(body?.storyboard?.beats)
            ? body.storyboard.beats.length
            : 0;
        if (beatCount > 0) {
          console.log(`[daily] 分镜已就绪（第 ${attempt} 次轮询，${beatCount} beats）：${url}`);
          return;
        }
        detail = "响应 200 但分镜 beats 为空";
      } else if (status === 401 || status === 403) {
        throw new Error(`分镜接口鉴权失败（HTTP ${status}）：请核对 WECHAT_VIDEO_TOKEN 是否与服务器一致`);
      } else {
        detail = `HTTP ${status}`;
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes("鉴权失败")) throw err;
      detail = err instanceof Error ? err.message : String(err);
    }

    const remainMs = deadline - Date.now();
    if (remainMs <= 0) {
      throw new Error(`等待 ${date} 分镜超时（${waitMinutes} 分钟，共 ${attempt} 次轮询，最后状态：${detail}）`);
    }
    const sleepMs = Math.min(Math.max(5, pollSec) * 1000, remainMs);
    console.log(`[daily] 分镜尚未就绪（${detail}），${Math.round(sleepMs / 1000)}s 后重试（剩余 ${Math.ceil(remainMs / 60_000)} min）…`);
    await sleep(sleepMs);
  }
}

/** Removes strictly YYYY-MM-DD render directories older than keepDays to prevent Mac mini disk exhaustion. */
export async function pruneOldRenderDirs(outRoot: string, currentDate: string, keepDays: number): Promise<string[]> {
  if (keepDays <= 0) return [];
  const cutoff = addDays(currentDate, -keepDays);
  const entries = await readdir(outRoot, { withFileTypes: true }).catch(() => []);
  const removed: string[] = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ent.name) || !isValidDate(ent.name)) continue;
    if (ent.name === currentDate) continue;
    if (ent.name < cutoff) {
      await rm(path.join(outRoot, ent.name), { recursive: true, force: true }).catch(() => {});
      removed.push(ent.name);
    }
  }
  return removed;
}

async function main() {
  const startedAt = Date.now();
  const tz = (process.env.REPORT_TIME_ZONE || "Asia/Shanghai").trim();
  const date = arg("--date") ?? calendarDate(Date.now(), tz);
  if (!isValidDate(date)) {
    throw new Error(`日期格式无效（应为 YYYY-MM-DD）：${date}`);
  }

  const scheduleTime = arg("--schedule-time") ?? "07:30";
  const modeRaw = (arg("--mode") ?? "publish").toLowerCase();
  const mode: "publish" | "draft" | "dry-run" =
    modeRaw === "dry-run" ? "dry-run" : modeRaw === "draft" ? "draft" : "publish";
  const backend = (arg("--backend") ?? "hybrid").toLowerCase();
  const style = (arg("--style") ?? "editorial").toLowerCase();
  const outRoot = expand(arg("--out-root") ?? path.join(homedir(), "Movies", "e-acc-daily"));
  const outDir = path.join(outRoot, date);
  const base = (arg("--base") ?? process.env.WECHAT_VIDEO_BASE_URL ?? process.env.SITE_URL ?? SITE.defaultUrl).replace(/\/$/, "");
  const specPath = arg("--spec");
  const platePath = arg("--plate");
  const noWait = hasFlag("--no-wait") || Boolean(specPath);
  const waitMinutes = Number(arg("--wait-minutes") ?? 15);
  const pollSec = Number(arg("--poll-sec") ?? 30);
  const keepDays = Number(arg("--keep-days") ?? 14);
  const skipPublish = hasFlag("--skip-publish");
  const headed = hasFlag("--headed");

  console.log(`[daily] 启动 e/acc AI 早报日更流水线 | date=${date} backend=${backend} style=${style} mode=${mode} schedule=${scheduleTime}`);
  console.log(`[daily] 输出目录：${outDir}`);

  // Step 1: Wait for 07:07 auto-generated storyboard on e-acc.ai
  if (!noWait) {
    const token = (process.env.WECHAT_VIDEO_TOKEN ?? "").trim();
    if (!token) {
      throw new Error("缺少 WECHAT_VIDEO_TOKEN（无法轮询 /api/wechat-video/:date；本地调试可传 --spec <json>）");
    }
    await waitForStoryboard(base, date, token, Number.isFinite(waitMinutes) ? waitMinutes : 15, Number.isFinite(pollSec) ? pollSec : 30);
  }

  // Step 2: Render video & dual covers via scripts/wechat-video.ts
  const renderArgs = [
    "--env-file-if-exists=.env",
    path.join(HERE, "wechat-video.ts"),
    date,
    "--backend",
    backend,
    "--style",
    style,
    "--out",
    outDir,
    "--base",
    base,
  ];
  if (specPath) renderArgs.push("--spec", expand(specPath));
  if (platePath) renderArgs.push("--plate", expand(platePath));

  console.log(`[daily] 正在渲染视频与双比例封面（${backend} / ${style}）…`);
  const renderRes = await runSubprocess(process.execPath, renderArgs);
  if (renderRes.code !== 0) {
    const errMsg = `视频渲染失败（exit ${renderRes.code}）`;
    await notifyVideoEvent({
      title: `AI 早报 ${date} 渲染失败`,
      body: `${errMsg}\n\n最近日志：\n${renderRes.tail.slice(-1500)}`,
      level: "error",
    });
    process.exit(renderRes.code);
  }

  // Step 3: Publish / Save Draft / Dry-Run via scripts/wechat-video-publish.ts
  const cover3x4 = path.join(outDir, "cover-3x4.png");
  const hasCover = await fileExists(cover3x4);
  if (!skipPublish) {
    const publishArgs = [
      "--env-file-if-exists=.env",
      path.join(HERE, "wechat-video-publish.ts"),
      "--dir",
      outDir,
      "--mode",
      mode,
      "--schedule-time",
      scheduleTime,
    ];
    if (headed) publishArgs.push("--headed");

    console.log(`[daily] 正在执行视频号发布流（mode=${mode}, schedule=${scheduleTime}）…`);
    const pubRes = await runSubprocess(process.execPath, publishArgs);
    if (pubRes.code === EXIT_AUTH_REQUIRED) {
      // wechat-video-publish.ts has already saved auth-expired.png and notified Telegram/WeChat.
      console.error(`[daily] 视频号登录态已失效或触发安全验证（exit ${EXIT_AUTH_REQUIRED}），已通知维护者人工扫码。`);
      process.exit(EXIT_AUTH_REQUIRED);
    }
    if (pubRes.code !== 0) {
      await notifyVideoEvent({
        title: `AI 早报 ${date} 视频号发布失败`,
        body: `视频已渲染完成（${outDir}），但上传/发布阶段失败（exit ${pubRes.code}）。\n\n最近日志：\n${pubRes.tail.slice(-1500)}`,
        level: "error",
        imagePath: hasCover ? cover3x4 : undefined,
      });
      process.exit(pubRes.code);
    }
  } else {
    await notifyVideoEvent({
      title: `AI 早报 ${date} 渲染完成（已跳过自动上传）`,
      body: `输出目录：${outDir}\n可手动执行：npm run wechat-video:publish -- --dir "${outDir}" --mode draft`,
      level: "success",
      imagePath: hasCover ? cover3x4 : undefined,
    });
  }

  // Step 4: Disk hygiene on Mac mini
  const pruned = await pruneOldRenderDirs(outRoot, date, Number.isFinite(keepDays) ? keepDays : 14);
  if (pruned.length > 0) {
    console.log(`[daily] 已清理 ${pruned.length} 个超过 ${keepDays} 天的历史渲染目录：${pruned.join(", ")}`);
  }

  const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
  console.log(`[daily] 完成！总耗时 ${elapsedSec}s | 输出：${outDir}`);
}

const isEntrypoint = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main().catch(async (err) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[daily] 错误：${msg}`);
    await notifyVideoEvent({
      title: "AI 早报日更流水线异常中止",
      body: msg,
      level: "error",
    }).catch(() => {});
    process.exit(1);
  });
}
