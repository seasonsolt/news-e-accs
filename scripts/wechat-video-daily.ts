// Unattended self-contained Mac mini daily runner for 视频号 「AI 早报」:
//   07:00 / 08:00  e-acc.ai daily edition publishes
//   07:10          Mac mini launchd fires this script (default 85m adaptive wait catches both 07:00 & 08:00):
//                  1) Acquires per-day lockfile & checks idempotent skip-if-already-rendered guard (--force overrides)
//                  2) Probes server GET /api/wechat-video/:date; if 404 or legacy v1, polls public
//                     GET /api/v1/dailies/:date?lang=zh and runs scripts/wechat-video-generate-spec.ts locally
//                     (via mini's logged-in `agy` or HTTP LLM) to build today's editorial_plate v2 spec + 4K plate
//                  3) Renders 1080×1920 MP4 + dual covers (`editorial_plate`, `--backend hybrid` zero-GPU default)
//                  4) Pre-stages into 视频号助手草稿箱 (`--mode draft` default unless WECHAT_VIDEO_AUTOPUBLISH_ENABLED=true)
//                     so the maintainer only needs 1-click final review & publish
//                  5) Writes crisp `REVIEW.md` with cover/MP4 paths, QA score, loudness, caption, pinned comment & status
//                  6) Sends Telegram / WeChat / macOS notification & prunes render directories older than 14 days
//
// Usage:
//   npm run wechat-video:daily -- [--date YYYY-MM-DD] [--schedule-time 07:30] [--mode draft|publish|dry-run]
//     [--backend hybrid|auto|ssh|colab] [--style editorial|obsidian] [--out-root ~/Movies/e-acc-daily]
//     [--no-wait] [--wait-minutes 85] [--poll-sec 30] [--keep-days 14] [--local-spec] [--force]
//     [--skip-publish] [--spec <path.json>] [--plate <path>] [--headed]
import { spawn } from "node:child_process";
import { mkdir, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { addDays, beijingIso, calendarDate, isValidDate } from "@aihot/contracts/time";
import { sanitizeWechatShortTitle } from "@aihot/contracts/wechat-video";
import { SITE } from "@aihot/site";
import { notifyVideoEvent } from "./wechat-video-notify.ts";
import { EXIT_AUTH_REQUIRED, type PublishStatusRecord, type VideoRenderMetrics } from "./wechat-video-publish.ts";
import { redactSecrets, sendTelegramReviewPackage } from "./wechat-video-telegram-bot.ts";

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

async function fileExists(p: string, minBytes = 1): Promise<boolean> {
  return stat(p).then((s) => s.isFile() && s.size >= minBytes).catch(() => false);
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Acquires a per-day lockfile in outRoot to prevent overlapping launchd/manual runs. */
async function acquireDailyLock(outRoot: string, date: string): Promise<() => Promise<void>> {
  await mkdir(outRoot, { recursive: true });
  const lockPath = path.join(outRoot, `.daily-${date}.lock`);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fh = await open(lockPath, "wx");
      await fh.writeFile(JSON.stringify({ pid: process.pid, date, startedAt: beijingIso(Date.now()) }), "utf8");
      await fh.close();
      return async () => {
        await rm(lockPath, { force: true }).catch(() => {});
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw err;
      const existing = await readFile(lockPath, "utf8").then((raw) => JSON.parse(raw) as { pid?: number }).catch(() => null);
      if (existing?.pid && isPidAlive(existing.pid)) {
        throw new Error(`当日流水线已在运行中（PID ${existing.pid}，锁文件：${lockPath}）`);
      }
      await rm(lockPath, { force: true }).catch(() => {});
    }
  }
  throw new Error(`无法获取日更锁文件：${lockPath}`);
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

/** Probes server GET /api/wechat-video/:date once; returns true only if a live v2 storyboard is already ready. */
async function probeServerV2Storyboard(base: string, date: string, token: string): Promise<"v2_ready" | "missing_or_legacy" | "auth_error"> {
  const url = `${base.replace(/\/$/, "")}/api/wechat-video/${date}`;
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401 || res.status === 403) return "auth_error";
    if (!res.ok) return "missing_or_legacy";
    const body = (await res.json().catch(() => null)) as {
      version?: number;
      beats?: unknown[];
      storyboard?: { version?: number; beats?: unknown[] };
    } | null;
    const isV2 = body?.version === 2 || body?.storyboard?.version === 2;
    const beats = Array.isArray(body?.beats) ? body.beats : Array.isArray(body?.storyboard?.beats) ? body.storyboard.beats : [];
    return isV2 && beats.length > 0 ? "v2_ready" : "missing_or_legacy";
  } catch {
    return "missing_or_legacy";
  }
}

/** Polls public GET /api/v1/dailies/:date?lang=zh until today's daily edition is published (supports both 07:00 & 08:00). */
async function waitForPublicDaily(base: string, date: string, waitMinutes: number, pollSec: number): Promise<void> {
  const url = `${base.replace(/\/$/, "")}/api/v1/dailies/${date}?lang=zh`;
  const deadline = Date.now() + Math.max(1, waitMinutes) * 60_000;
  let attempt = 0;

  while (true) {
    attempt += 1;
    let detail = "";
    try {
      const res = await fetch(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(20_000),
      });
      if (res.ok) {
        const body = (await res.json().catch(() => null)) as {
          report?: { lead?: unknown; sections?: unknown[]; items?: unknown[]; highlights?: unknown[] };
          sections?: unknown[];
          items?: unknown[];
        } | null;
        const rep = body?.report;
        const hasContent =
          Boolean(rep?.lead) ||
          (Array.isArray(rep?.sections) && rep.sections.length > 0) ||
          (Array.isArray(rep?.items) && rep.items.length > 0) ||
          (Array.isArray(rep?.highlights) && rep.highlights.length > 0) ||
          (Array.isArray(body?.sections) && body.sections.length > 0) ||
          (Array.isArray(body?.items) && body.items.length > 0);
        if (hasContent) {
          console.log(`[daily] 当日公开日报已就绪（第 ${attempt} 次轮询）：${url}`);
          return;
        }
        detail = "响应 200 但日报条目为空";
      } else {
        detail = `HTTP ${res.status}`;
      }
    } catch (err) {
      detail = err instanceof Error ? err.message : String(err);
    }

    const remainMs = deadline - Date.now();
    if (remainMs <= 0) {
      throw new Error(`等待 ${date} 公开日报超时（${waitMinutes} 分钟，共 ${attempt} 次轮询，最后状态：${detail}）`);
    }
    const sleepMs = Math.min(Math.max(5, pollSec) * 1000, remainMs);
    console.log(`[daily] 公开日报尚未就绪（${detail}），${Math.round(sleepMs / 1000)}s 后重试（剩余 ${Math.ceil(remainMs / 60_000)} min）…`);
    await sleep(sleepMs);
  }
}

/** Generates crisp REVIEW.md in outDir so the maintainer has every asset, QA metric, caption & 1-click next step. */
async function writeReviewMarkdown(options: {
  outDir: string;
  date: string;
  specSource: string;
  publishStatus: PublishStatusRecord | null;
  publishSkipped: boolean;
}): Promise<string> {
  const readOpt = (name: string) => readFile(path.join(options.outDir, name), "utf8").catch(() => "");
  const [metricsRaw, checkRaw, captionRaw, pinnedRaw] = await Promise.all([
    readOpt("metrics.json"),
    readOpt("check.txt"),
    readOpt("caption.txt"),
    readOpt("pinned-comment.txt"),
  ]);
  const metrics = metricsRaw ? (JSON.parse(metricsRaw) as VideoRenderMetrics & { backend?: string; ttsEngine?: string; fps?: number }) : {};
  const mp4Path = path.join(options.outDir, `AI早报-${options.date}.mp4`);
  const cover3x4 = path.join(options.outDir, "cover-3x4.png");
  const cover9x16 = path.join(options.outDir, "cover-9x16.png");
  const contactSheet = path.join(options.outDir, "contact-sheet.jpg");
  const optionalFile = async (name: string) => {
    const p = path.join(options.outDir, name);
    return (await fileExists(p, 512)) ? p : null;
  };
  const [landscapeMp4, cover16x9, qaSheet, publishPackMd, factCheckJson] = await Promise.all([
    optionalFile(`AI早报-${options.date}-16x9.mp4`),
    optionalFile("cover-16x9.png"),
    optionalFile("qa-contact-sheet.jpg"),
    optionalFile("PUBLISH_PACK.md"),
    optionalFile("fact-check.json"),
  ]);
  const hasSubtitles = await fileExists(path.join(options.outDir, "subtitles.srt"), 1);
  const shortTitle = sanitizeWechatShortTitle(
    metrics.coverHookHeadline ?? captionRaw.split("\n")[0] ?? "",
    options.date,
  );

  const pub = options.publishStatus;
  let statusBanner: string;
  let nextAction: string;
  if (options.publishSkipped) {
    statusBanner = "🟡 成片已就绪（本次跳过自动上传）";
    nextAction = `上传至视频号草稿箱：\n\`\`\`bash\nnpm run wechat-video:publish -- --dir "${options.outDir}" --mode draft\n\`\`\``;
  } else if (pub?.status === "draft") {
    statusBanner = "✅ 已存入视频号草稿箱，等待最终审核发表";
    nextAction = "打开视频号助手（`https://channels.weixin.qq.com/platform/post/list`）→ **草稿箱** → 预览成片与 3:4 封面，确认无误后点击「发表」，并将下方置顶评论发到评论区并置顶。";
  } else if (pub?.status === "published" || pub?.status === "scheduled") {
    statusBanner = `✅ 视频号已${pub.status === "scheduled" ? "定时" : ""}发表（${pub.detail}）`;
    nextAction = "已自动发表；如需互动请复制下方置顶评论发布。";
  } else if (pub?.status === "auth_required") {
    statusBanner = "⚠️ 视频号登录态尚未建立或已过期（需一次人工扫码）";
    nextAction = [
      `1. 在 Mac mini 图形界面运行一次扫码登录：`,
      "```bash",
      "npm run wechat-video:login",
      "```",
      `2. 扫码保存持久化登录态后，将今日成片推入草稿箱：`,
      "```bash",
      `npm run wechat-video:publish -- --dir "${options.outDir}" --mode draft`,
      "```",
    ].join("\n");
  } else if (pub?.status === "dry-run") {
    statusBanner = "ℹ️ 仅执行了发布门控演练（dry-run）";
    nextAction = `推入草稿箱：\n\`\`\`bash\nnpm run wechat-video:publish -- --dir "${options.outDir}" --mode draft\n\`\`\``;
  } else {
    statusBanner = "⚠️ 成片已就绪，上传状态未知";
    nextAction = `手动推入草稿箱：\n\`\`\`bash\nnpm run wechat-video:publish -- --dir "${options.outDir}" --mode draft\n\`\`\``;
  }

  const lines = [
    `# e/acc AI 早报视频审核单 · ${options.date}`,
    "",
    `> **当前状态**：${statusBanner}`,
    `> **更新时间**：${beijingIso(Date.now())}`,
    "",
    "> 试着复述开头的主张。它说出了谁的委屈或痛快？反对它的人有什么好理由？哪句原文能撑住这个判断？",
    "",
    "## 1. 交付文件",
    "",
    `- **成片 MP4**：\`${mp4Path}\``,
    `- **3:4 推荐流封面**：\`${cover3x4}\``,
    `- **9:16 竖屏封面**：\`${cover9x16}\``,
    `- **全片分镜缩略图**：\`${contactSheet}\``,
    ...(landscapeMp4 ? [`- **16:9 横屏成片**：\`${landscapeMp4}\``] : []),
    ...(cover16x9 ? [`- **16:9 横屏封面**：\`${cover16x9}\``] : []),
    ...(hasSubtitles ? [`- [逐句字幕](./subtitles.srt)`] : []),
    ...(qaSheet ? [`- **画面质检拼图**：\`${qaSheet}\``] : []),
    ...(publishPackMd ? [`- **多平台文案包**：\`${publishPackMd}\``] : []),
    ...(factCheckJson ? [`- **事实核验清单**：\`${factCheckJson}\``] : []),
    ...(pub?.screenshotPath ? [`- **视频号助手截图**：\`${pub.screenshotPath}\``] : []),
    "",
    "## 2. 质量与母带指标",
    "",
    `| 指标 | 结果 |`,
    `| --- | --- |`,
    `| 分镜来源 | ${options.specSource} |`,
    `| 视觉风格 | \`${metrics.visualStyle ?? "editorial_plate"}\` |`,
    `| 合成后端 / 配音 | \`${metrics.backend ?? "hybrid"}\` / \`${metrics.ttsEngine ?? "elevenlabs"}\` |`,
    `| 成片时长 / 帧率 | ${metrics.durationSec ?? "?"}s · ${metrics.fps ?? 30} fps (1080×1920) |`,
    `| 分镜质量分 | ${metrics.qualityScore ?? "N/A"} / 100 |`,
    `| 字幕对齐覆盖率 | ${typeof metrics.alignmentCoverage === "number" ? `${Math.round(metrics.alignmentCoverage * 100)}%` : "N/A"} |`,
    ...(metrics.pacing ? [`| 开场时长 | ${metrics.pacing.hookSec.toFixed(2)} 秒 |`] : []),
    `| 成片自检 | ${checkRaw.trim().replaceAll("|", "｜").replaceAll("\n", "<br>") || "未生成"} |`,
    `| 编码后实测 | ${metrics.loudness?.outputI ?? "?"} LUFS / ${metrics.loudness?.outputTp ?? "?"} dBTP |`,
    `| 母带响度目标 | ${metrics.loudness?.targetI ?? -14} LUFS / ${metrics.loudness?.targetTp ?? -1} dBTP（输入 ${metrics.loudness?.inputI ?? "?"} LUFS） |`,
    `| 视频号助手状态 | ${pub ? `${pub.status}（${pub.detail}）` : options.publishSkipped ? "skipped" : "unknown"} |`,
    "",
    ...(metrics.pacing?.note ? [metrics.pacing.note, ""] : []),
    "## 3. 下一步操作",
    "",
    "- [ ] 静音看开头，确认看得懂主角和变化。只听声音再过一遍，复听产品名和数字。",
    "- [ ] 逐条对照来源，确认版本、单位、测试条件和时间。区分原话与编辑判断。",
    "- [ ] 核对封面问题在正文中有答案，检查字幕和视频号按钮是否重叠。",
    "",
    nextAction,
    "",
    "## 4. 短标题与描述文案",
    "",
    `- **短标题**：\`${Array.from(shortTitle).slice(0, 16).join("")}\``,
    "",
    "```text",
    captionRaw.trim() || "（无文案）",
    "```",
    "",
    "## 5. 一键复制置顶评论",
    "",
    "```text",
    pinnedRaw.trim() || "（无置顶评论）",
    "```",
    "",
  ];

  const reviewPath = path.join(options.outDir, "REVIEW.md");
  await writeFile(reviewPath, lines.join("\n"), "utf8");
  return reviewPath;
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
  const defaultMode = process.env.WECHAT_VIDEO_AUTOPUBLISH_ENABLED === "true" ? "publish" : "draft";
  const modeRaw = (arg("--mode") ?? defaultMode).toLowerCase();
  const mode: "publish" | "draft" | "dry-run" =
    modeRaw === "dry-run" ? "dry-run" : modeRaw === "publish" ? "publish" : "draft";
  const backend = (arg("--backend") ?? process.env.WECHAT_VIDEO_BACKEND ?? "hybrid").toLowerCase();
  const style = (arg("--style") ?? "editorial").toLowerCase();
  const outRoot = expand(arg("--out-root") ?? path.join(homedir(), "Movies", "e-acc-daily"));
  const outDir = path.join(outRoot, date);
  const base = (arg("--base") ?? process.env.WECHAT_VIDEO_BASE_URL ?? process.env.SITE_URL ?? SITE.defaultUrl).replace(/\/$/, "");
  const explicitSpecPath = arg("--spec") ? expand(arg("--spec")!) : null;
  const explicitPlatePath = arg("--plate") ? expand(arg("--plate")!) : null;
  const localSpecForced = hasFlag("--local-spec");
  const force = hasFlag("--force");
  const noWait = hasFlag("--no-wait") || Boolean(explicitSpecPath);
  const waitMinutes = Number(arg("--wait-minutes") ?? 85);
  const pollSec = Number(arg("--poll-sec") ?? 30);
  const keepDays = Number(arg("--keep-days") ?? 14);
  const skipPublish = hasFlag("--skip-publish");
  const skipTelegramReview = hasFlag("--skip-telegram-review");
  const headed = hasFlag("--headed");
  const waitLogin = hasFlag("--wait-login");

  const releaseLock = await acquireDailyLock(outRoot, date);
  try {
    await mkdir(outDir, { recursive: true });
    console.log(
      `[daily] 启动 e/acc AI 早报自闭环流水线 | date=${date} backend=${backend} style=${style} mode=${mode} schedule=${scheduleTime}`,
    );
    console.log(`[daily] 输出目录：${outDir}`);

    const expectedMp4 = path.join(outDir, `AI早报-${date}.mp4`);
    const expectedMetrics = path.join(outDir, "metrics.json");
    const alreadyRendered = !force && (await fileExists(expectedMp4, 50_000)) && (await fileExists(expectedMetrics, 100));

    let specPath = explicitSpecPath;
    let platePath = explicitPlatePath;
    let specSource = explicitSpecPath ? `local-arg (${path.basename(explicitSpecPath)})` : "cached-render";

    if (alreadyRendered) {
      console.log(`[daily] 检测到今日成片已存在（${expectedMp4}），跳过重复分镜与渲染（传 --force 可强制重跑）。`);
    } else {
      // Step 1: Resolve v2 Storyboard — prefer live server v2 endpoint when deployed, else self-contained local spec gen!
      if (!specPath) {
        const token = (process.env.WECHAT_VIDEO_TOKEN ?? "").trim();
        let useServerSpec = false;
        if (!localSpecForced && token) {
          const probe = await probeServerV2Storyboard(base, date, token);
          if (probe === "v2_ready") {
            useServerSpec = true;
            specSource = `server (${base}/api/wechat-video/${date})`;
            console.log(`[daily] 服务器 v2 分镜已就绪，直接拉取：${base}/api/wechat-video/${date}`);
          } else if (probe === "auth_error") {
            console.warn("[daily] 服务器 /api/wechat-video 鉴权失败，切换至公开接口本地自生成闭环。");
          } else {
            console.log("[daily] 服务器尚无当日 v2 分镜（404 或旧版），启用 Mac mini 本地自生成闭环…");
          }
        }

        if (!useServerSpec) {
          if (!noWait) {
            await waitForPublicDaily(base, date, Number.isFinite(waitMinutes) ? waitMinutes : 85, Number.isFinite(pollSec) ? pollSec : 30);
          }
          specPath = path.join(outDir, "render-spec.json");
          platePath = platePath ?? path.join(outDir, "plate.jpg");
          specSource = "local-standalone (wechat-video-generate-spec.ts)";

          const genArgs = [
            "--env-file-if-exists=.env",
            path.join(HERE, "wechat-video-generate-spec.ts"),
            date,
            "--base",
            base,
            "--out",
            specPath,
            "--plate-out",
            platePath,
            "--provider",
            "auto",
          ];
          console.log(`[daily] 正在本地生成 ${date} v2 分镜与 4K 晨报头图…`);
          const genRes = await runSubprocess(process.execPath, genArgs);
          if (genRes.code !== 0) {
            await notifyVideoEvent({
              title: `AI 早报 ${date} 本地分镜生成失败`,
              body: `wechat-video-generate-spec.ts 退出码 ${genRes.code}\n\n最近日志：\n${genRes.tail.slice(-1500)}`,
              level: "error",
            });
            process.exit(genRes.code);
          }
          if (!(await fileExists(platePath, 1024))) {
            platePath = null;
          }
        }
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
      if (specPath) renderArgs.push("--spec", specPath);
      if (platePath) renderArgs.push("--plate", platePath);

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
    }

    // Step 3: Push into 视频号助手草稿箱 (default) or publish (strictly gated) via scripts/wechat-video-publish.ts
    const cover3x4 = path.join(outDir, "cover-3x4.png");
    const hasCover = await fileExists(cover3x4, 512);
    const statusPath = path.join(outDir, "publish-status.json");
    const prevPubStatus = await readFile(statusPath, "utf8")
      .then((raw) => JSON.parse(raw) as PublishStatusRecord)
      .catch(() => null);
    const alreadyStaged =
      !force &&
      mode !== "dry-run" &&
      prevPubStatus &&
      (prevPubStatus.status === "draft" || prevPubStatus.status === "published" || prevPubStatus.status === "scheduled");

    let publishExitCode = 0;
    if (skipPublish) {
      const reviewPath = await writeReviewMarkdown({
        outDir,
        date,
        specSource,
        publishStatus: prevPubStatus,
        publishSkipped: true,
      });
      await notifyVideoEvent({
        title: `AI 早报 ${date} 成片已就绪（已跳过自动上传）`,
        body: `审核清单：${reviewPath}\n手动推入草稿箱：\nnpm run wechat-video:publish -- --dir "${outDir}" --mode draft`,
        level: "success",
        imagePath: hasCover ? cover3x4 : undefined,
      });
    } else if (alreadyStaged) {
      console.log(`[daily] 检测到今日视频已完成视频号操作（${prevPubStatus.status}），跳过重复上传（传 --force 可重传）。`);
      await writeReviewMarkdown({ outDir, date, specSource, publishStatus: prevPubStatus, publishSkipped: false });
    } else {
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
      if (waitLogin) publishArgs.push("--wait-login");

      console.log(`[daily] 正在执行视频号助手预置流程（mode=${mode}, schedule=${scheduleTime}）…`);
      const pubRes = await runSubprocess(process.execPath, publishArgs);
      publishExitCode = pubRes.code;

      const latestStatus = await readFile(statusPath, "utf8")
        .then((raw) => JSON.parse(raw) as PublishStatusRecord)
        .catch(() => null);
      const reviewPath = await writeReviewMarkdown({
        outDir,
        date,
        specSource,
        publishStatus: latestStatus,
        publishSkipped: false,
      });
      console.log(`[daily] 已生成人工审核单：${reviewPath}`);

      if (publishExitCode === EXIT_AUTH_REQUIRED) {
        // wechat-video-publish.ts has already saved auth-expired.png and notified Telegram/WeChat.
        console.error(`[daily] 视频号登录态尚未建立或已过期（exit ${EXIT_AUTH_REQUIRED}），已生成 REVIEW.md 并通知维护者扫码。`);
      } else if (publishExitCode !== 0) {
        await notifyVideoEvent({
          title: `AI 早报 ${date} 视频号上传失败`,
          body: `成片已渲染完成（审核单：${reviewPath}），但上传阶段失败（exit ${publishExitCode}）。\n\n最近日志：\n${pubRes.tail.slice(-1500)}`,
          level: "error",
          imagePath: hasCover ? cover3x4 : undefined,
        });
      }
    }

    // Step 3b: Send rich playable MP4 + 3:4 cover + inline approval buttons to Telegram when configured.
    // Runs even if Channels exited 20 (auth_required) so the owner can review today's video directly on mobile;
    // skipped on --skip-telegram-review (e.g. bot /run which sends once), dry-run, or idempotent alreadyStaged re-runs.
    const hasTelegram = Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim() && process.env.TELEGRAM_CHAT_ID?.trim());
    if (hasTelegram && !skipTelegramReview && !alreadyStaged && mode !== "dry-run") {
      try {
        console.log("[daily] 正在向 Telegram 推送可播放成片、3:4 封面与一键发表审核卡片…");
        const tgRes = await sendTelegramReviewPackage(outDir);
        console.log(
          `[daily] Telegram 审核包推送完成（video=${tgRes.videoSent} preview720p=${tgRes.transcodedPreview} msgId=${tgRes.reviewMessageId ?? "none"}）。`,
        );
      } catch (err) {
        const safeErr = redactSecrets(err instanceof Error ? err.message : String(err));
        console.warn(`[daily] Telegram 审核包推送失败（不影响本地交付物）：${safeErr}`);
      }
    }

    // Step 4: Disk hygiene on Mac mini
    const pruned = await pruneOldRenderDirs(outRoot, date, Number.isFinite(keepDays) ? keepDays : 14);
    if (pruned.length > 0) {
      console.log(`[daily] 已清理 ${pruned.length} 个超过 ${keepDays} 天的历史渲染目录：${pruned.join(", ")}`);
    }

    const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
    console.log(`[daily] 流水线结束（耗时 ${elapsedSec}s）| 输出：${outDir}`);
    if (publishExitCode !== 0) {
      process.exit(publishExitCode);
    }
  } finally {
    await releaseLock();
  }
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
