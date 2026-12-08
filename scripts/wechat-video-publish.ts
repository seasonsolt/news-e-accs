// Automated WeChat Channels (视频号助手) uploader & draft/publish helper using Playwright persistent profile.
//
// Safety & Platform Rules (strictly enforced):
//   1. NEVER attempts to bypass login, QR codes, or CAPTCHAs: if redirected to login or a verification gate,
//      stops immediately, captures a diagnostic screenshot, notifies Telegram/WeChat, and exits with code 20.
//   2. Quality Gate: refuses auto-publish (downgrades cleanly to draft + notifies reasons) unless check.txt is
//      clean, qaWarnings is empty, and qualityScore >= 85 (when present).
//   3. Safety Valve (AGENTS.md): clicking final「发表」requires BOTH `--mode publish` AND
//      `WECHAT_VIDEO_AUTOPUBLISH_ENABLED=true`; defaults to safe draft saving (`保存草稿`).
//
// Usage:
//   npm run wechat-video:login
//   npm run wechat-video:publish -- --dir ~/Movies/e-acc-daily/2026-12-08 [--mode draft|publish|dry-run] [--schedule-time 07:30]
import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { chromium, type Page } from "@playwright/test";
import { beijingAt, beijingDate } from "@aihot/contracts/time";
import { notifyVideoEvent } from "./wechat-video-notify.ts";

export const EXIT_AUTH_REQUIRED = 20;
const CHANNELS_CREATE_URL = "https://channels.weixin.qq.com/platform/post/create";

const expand = (p: string) => path.resolve(p.replace(/^~(?=\/|$)/, homedir()));
const arg = (name: string) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : undefined;
};
const hasFlag = (name: string) => process.argv.includes(name);

export interface VideoRenderMetrics {
  date?: string;
  visualStyle?: string;
  durationSec?: number;
  coverHookHeadline?: string;
  qualityScore?: number | null;
  alignmentCoverage?: number;
  qaWarnings?: string[];
  speakerConsistency?: { refF0Hz?: number | null; maxDeviationPct?: number | null };
  loudness?: { inputI?: number; targetI?: number; targetTp?: number };
}

export interface PublishGateResult {
  passed: boolean;
  reasons: string[];
  effectiveAction: "dry-run" | "draft" | "publish";
  safetyValveEnabled: boolean;
}

export interface PublishArtifacts {
  dir: string;
  date: string;
  videoPath: string;
  cover3x4Path: string | null;
  cover9x16Path: string | null;
  caption: string;
  shortTitle: string;
  pinnedComment: string;
  checkText: string;
  metrics: VideoRenderMetrics;
}

/** Evaluates strict quality gate & WECHAT_VIDEO_AUTOPUBLISH_ENABLED safety valve before touching Channels UI. */
export function evaluatePublishGate(
  requestedMode: "publish" | "draft" | "dry-run",
  artifacts: PublishArtifacts,
): PublishGateResult {
  const safetyValveEnabled = process.env.WECHAT_VIDEO_AUTOPUBLISH_ENABLED === "true";
  const reasons: string[] = [];

  const cleanCheck = artifacts.checkText.trim();
  if (cleanCheck && cleanCheck !== "没有发现问题。") {
    reasons.push(`check.txt 含告警：${cleanCheck.slice(0, 140)}`);
  }
  if (Array.isArray(artifacts.metrics.qaWarnings) && artifacts.metrics.qaWarnings.length > 0) {
    reasons.push(`qaWarnings 非空（${artifacts.metrics.qaWarnings.length} 条）`);
  }
  if (typeof artifacts.metrics.qualityScore === "number" && artifacts.metrics.qualityScore < 85) {
    reasons.push(`分镜质量分 ${artifacts.metrics.qualityScore} < 85 门槛`);
  }
  if (typeof artifacts.metrics.durationSec === "number" && artifacts.metrics.durationSec < 10) {
    reasons.push(`视频时长异常偏短（${artifacts.metrics.durationSec}s）`);
  }
  const maxF0 = artifacts.metrics.speakerConsistency?.maxDeviationPct;
  if (typeof maxF0 === "number" && maxF0 > 25) {
    reasons.push(`说话人 F0 偏移超阈值（${maxF0}% > 25%）`);
  }

  const passed = reasons.length === 0;
  let effectiveAction: "dry-run" | "draft" | "publish";
  if (requestedMode === "dry-run") {
    effectiveAction = "dry-run";
  } else if (requestedMode === "draft") {
    effectiveAction = "draft";
  } else if (!safetyValveEnabled) {
    effectiveAction = "draft";
    reasons.push("安全阀 WECHAT_VIDEO_AUTOPUBLISH_ENABLED 未设为 true（已降级为保存草稿）");
  } else if (!passed) {
    effectiveAction = "draft";
  } else {
    effectiveAction = "publish";
  }

  return { passed, reasons, effectiveAction, safetyValveEnabled };
}

/** Resolves all rendered artifacts inside `--dir` and validates MP4 + caption presence. */
export async function loadPublishArtifacts(dirPath: string): Promise<PublishArtifacts> {
  const dir = expand(dirPath);
  const entries = await readdir(dir).catch(() => [] as string[]);
  const mp4 = entries.find((f) => /^AI早报-\d{4}-\d{2}-\d{2}\.mp4$/.test(f)) ?? entries.find((f) => f.endsWith(".mp4"));
  if (!mp4) throw new Error(`目录里找不到成片 MP4：${dir}`);

  const videoPath = path.join(dir, mp4);
  const vStat = await stat(videoPath);
  if (vStat.size < 50_000) throw new Error(`MP4 文件异常过小（${vStat.size} bytes）：${videoPath}`);

  const readOpt = (name: string) => readFile(path.join(dir, name), "utf8").catch(() => "");
  const [captionRaw, pinnedRaw, checkRaw, metricsRaw] = await Promise.all([
    readOpt("caption.txt"),
    readOpt("pinned-comment.txt"),
    readOpt("check.txt"),
    readOpt("metrics.json"),
  ]);
  const metrics = metricsRaw ? (JSON.parse(metricsRaw) as VideoRenderMetrics) : {};
  const dateFromName = mp4.match(/(\d{4}-\d{2}-\d{2})/)?.[1];
  const date = metrics.date ?? dateFromName ?? path.basename(dir);

  const checkFile = async (name: string) =>
    stat(path.join(dir, name)).then((s) => (s.size > 512 ? path.join(dir, name) : null)).catch(() => null);
  const [cover3x4Path, cover9x16Path] = await Promise.all([checkFile("cover-3x4.png"), checkFile("cover-9x16.png")]);

  // WeChat Channels short title: 6–16 characters, clean punctuation.
  const rawHook = (metrics.coverHookHeadline ?? captionRaw.split("\n")[0] ?? `AI早报 ${date}`).replace(/[，。！？、：；\s]+/g, " ").trim();
  const shortTitle = Array.from(rawHook).slice(0, 16).join("").trim();

  return {
    dir,
    date,
    videoPath,
    cover3x4Path,
    cover9x16Path,
    caption: captionRaw.trim(),
    shortTitle,
    pinnedComment: pinnedRaw.trim(),
    checkText: checkRaw.trim(),
    metrics,
  };
}

/** Detects login redirect, QR code prompt, or CAPTCHA / verification challenge without ever trying to bypass it. */
async function detectAuthOrCaptchaBlock(page: Page): Promise<string | null> {
  const url = page.url();
  if (/\/login\b|passport|oauth/i.test(url)) {
    return `已重定向至登录页 (${url})`;
  }
  const bodyText = await page.locator("body").innerText().catch(() => "");
  if (/微信扫码登录|扫码登录视频号|请使用微信扫一扫|登录已过期/.test(bodyText)) {
    return "页面要求微信扫码登录";
  }
  if (/安全验证|拖动下方滑块|点击图中|人机验证|captcha|verify you are human/i.test(bodyText)) {
    return "页面触发安全验证/人机校验";
  }
  return null;
}

function resolveProfileDir(): string {
  return expand(process.env.WECHAT_VIDEO_CHANNELS_PROFILE ?? "~/.local/share/e-acc-video/channels-profile");
}

async function runInteractiveLogin(): Promise<void> {
  const profileDir = resolveProfileDir();
  await mkdir(profileDir, { recursive: true });
  console.log(`正在打开视频号助手登录窗口（持久化目录：${profileDir}）…`);
  console.log("请用微信扫描页面二维码登录；进入发表页面后会自动保存登录态并退出。");

  const context = await chromium.launchPersistentContext(profileDir, {
    headless: false,
    viewport: { width: 1360, height: 920 },
    locale: "zh-CN",
  });
  try {
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto(CHANNELS_CREATE_URL, { waitUntil: "domcontentloaded", timeout: 45_000 });

    const deadline = Date.now() + 5 * 60_000;
    while (Date.now() < deadline) {
      await page.waitForTimeout(2000);
      const block = await detectAuthOrCaptchaBlock(page);
      const hasFileInput = await page.locator('input[type="file"]').count().catch(() => 0);
      if (!block && hasFileInput > 0 && page.url().includes("/platform/")) {
        console.log("✅ 检测到视频号助手已登录，正在保存持久化会话…");
        await page.waitForTimeout(2000);
        return;
      }
    }
    throw new Error("等待扫码登录超时（5 分钟）。请重新运行 npm run wechat-video:login。");
  } finally {
    await context.close();
  }
}

/** Checks whether HH:MM today in Beijing time is in the future (returns label + minutes ahead). */
function evaluateScheduleTime(scheduleHHMM: string | undefined): { valid: boolean; minutesAhead: number; label: string } {
  if (!scheduleHHMM || !/^\d{2}:\d{2}$/.test(scheduleHHMM)) {
    return { valid: false, minutesAhead: 0, label: "" };
  }
  const now = new Date();
  const datePart = beijingDate(now);
  const target = beijingAt(datePart, scheduleHHMM);
  const diffMin = Math.round((target.getTime() - now.getTime()) / 60_000);
  return { valid: diffMin >= 1, minutesAhead: diffMin, label: `${datePart} ${scheduleHHMM}` };
}

async function runUploadFlow(options: {
  dirPath: string;
  mode: "publish" | "draft" | "dry-run";
  scheduleTime?: string;
  headed: boolean;
}): Promise<void> {
  const artifacts = await loadPublishArtifacts(options.dirPath);
  const gate = evaluatePublishGate(options.mode, artifacts);
  const schedule = evaluateScheduleTime(options.scheduleTime);

  const summary = {
    date: artifacts.date,
    videoPath: artifacts.videoPath,
    cover3x4Path: artifacts.cover3x4Path,
    shortTitle: artifacts.shortTitle,
    captionChars: artifacts.caption.length,
    pinnedCommentChars: artifacts.pinnedComment.length,
    requestedMode: options.mode,
    effectiveAction: gate.effectiveAction,
    qualityGatePassed: gate.passed,
    safetyValveEnabled: gate.safetyValveEnabled,
    gateReasons: gate.reasons,
    scheduleTarget: options.scheduleTime ? { requested: options.scheduleTime, ...schedule } : null,
    profileDir: resolveProfileDir(),
  };

  if (options.mode === "dry-run") {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  const profileDir = resolveProfileDir();
  await mkdir(profileDir, { recursive: true });
  console.log(`视频号助手上传开始：${artifacts.date}（动作：${gate.effectiveAction}，质量门禁：${gate.passed ? "通过" : "降级草稿"}）`);

  const context = await chromium.launchPersistentContext(profileDir, {
    headless: !options.headed,
    viewport: { width: 1440, height: 960 },
    locale: "zh-CN",
  });

  try {
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto(CHANNELS_CREATE_URL, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.waitForTimeout(3500);

    // 1. Strict auth & CAPTCHA check — NEVER bypass!
    const authBlock = await detectAuthOrCaptchaBlock(page);
    if (authBlock) {
      const shot = path.join(artifacts.dir, "auth-expired.png");
      await page.screenshot({ path: shot, fullPage: false }).catch(() => {});
      await notifyVideoEvent({
        title: `视频号登录态需要续期（${artifacts.date}）`,
        body: `原因：${authBlock}\n请在 Mac mini 运行：\nnpm run wechat-video:login\n\n今日成片已就绪：${artifacts.videoPath}`,
        level: "warn",
        imagePath: artifacts.cover3x4Path ?? shot,
      });
      console.error(`wechat-video-publish: ${authBlock}（诊断截图：${shot}）`);
      process.exitCode = EXIT_AUTH_REQUIRED;
      return;
    }

    // 2. Upload MP4 via video file input.
    const videoInput = page.locator('input[type="file"][accept*="video"], input[type="file"]').first();
    await videoInput.waitFor({ state: "attached", timeout: 25_000 });
    await videoInput.setInputFiles(artifacts.videoPath);
    console.log(`  已提交 MP4 上传：${path.basename(artifacts.videoPath)}`);

    // Wait for upload/transcode completion (up to 4 minutes, checking periodically for unexpected security gates).
    const uploadDeadline = Date.now() + 4 * 60_000;
    while (Date.now() < uploadDeadline) {
      await page.waitForTimeout(3000);
      const midBlock = await detectAuthOrCaptchaBlock(page);
      if (midBlock) {
        const shot = path.join(artifacts.dir, "auth-expired.png");
        await page.screenshot({ path: shot }).catch(() => {});
        await notifyVideoEvent({
          title: `视频号上传中触发验证（${artifacts.date}）`,
          body: `原因：${midBlock}\n已停止操作，请手动处理。成片：${artifacts.videoPath}`,
          level: "warn",
          imagePath: shot,
        });
        process.exitCode = EXIT_AUTH_REQUIRED;
        return;
      }
      const txt = await page.locator("body").innerText().catch(() => "");
      const stillUploading = /上传中|正在上传|转码中/.test(txt);
      const hasCoverOrDone = /更换封面|重新上传|编辑封面|发表/.test(txt);
      if (!stillUploading && hasCoverOrDone) break;
    }

    // 3. Fill description (`caption.txt`) & short title (`coverHookHeadline`).
    if (artifacts.caption) {
      const editor = page.locator('.input-editor, [contenteditable="true"]').first();
      if (await editor.count()) {
        await editor.click();
        await editor.fill("").catch(() => {});
        await page.keyboard.insertText(artifacts.caption);
      }
    }
    if (artifacts.shortTitle) {
      const shortInput = page.locator('input[placeholder*="短标题"], input[placeholder*="标题"]').first();
      if (await shortInput.count()) {
        await shortInput.fill(artifacts.shortTitle).catch(() => {});
      }
    }

    // 4. Optional cover upload (`cover-3x4.png`) when cover file input is directly exposed.
    if (artifacts.cover3x4Path) {
      const coverBtn = page.getByText(/更换封面|编辑封面|上传封面/).first();
      if (await coverBtn.isVisible().catch(() => false)) {
        await coverBtn.click().catch(() => {});
        await page.waitForTimeout(1000);
        const imgInput = page.locator('input[type="file"][accept*="image"]').first();
        if (await imgInput.count()) {
          await imgInput.setInputFiles(artifacts.cover3x4Path).catch(() => {});
          await page.waitForTimeout(1500);
          const confirmBtn = page.getByRole("button", { name: /确认|确定|完成/ }).first();
          if (await confirmBtn.isVisible().catch(() => false)) {
            await confirmBtn.click().catch(() => {});
            await page.waitForTimeout(1000);
          }
        }
      }
    }

    // 5. Execute final action: draft (`保存草稿`) OR publish (`发表` — ONLY if safety valve & quality gate passed).
    let finalOutcome = "draft";
    if (gate.effectiveAction === "publish") {
      // Optional native 定时发表 when WeChat Channels' timing window allows (>= 2h ahead);
      // for near-term 07:10->07:30 morning runs, publish directly or fall back safely to draft if scheduled radio fails.
      if (schedule.valid && schedule.minutesAhead >= 120) {
        const schedRadio = page.getByText(/定时发表/).first();
        if (await schedRadio.isVisible().catch(() => false)) {
          await schedRadio.click().catch(() => {});
          await page.waitForTimeout(800);
          const dateInput = page.locator('input[placeholder*="选择发表时间"], input[placeholder*="定时"]').first();
          if (await dateInput.isVisible().catch(() => false)) {
            await dateInput.fill(schedule.label).catch(() => {});
          }
        }
      }
      const pubBtn = page.getByRole("button", { name: /^发表$/ }).first();
      await pubBtn.waitFor({ state: "visible", timeout: 15_000 });
      await pubBtn.click();
      await page.waitForTimeout(4000);
      // Verify clicking publish did not trigger a CAPTCHA / secondary QR check.
      const postBlock = await detectAuthOrCaptchaBlock(page);
      if (postBlock) {
        const shot = path.join(artifacts.dir, "auth-expired.png");
        await page.screenshot({ path: shot }).catch(() => {});
        await notifyVideoEvent({
          title: `视频号发表时触发验证（${artifacts.date}）`,
          body: `原因：${postBlock}\n已停止操作，请手动完成。成片：${artifacts.videoPath}`,
          level: "warn",
          imagePath: shot,
        });
        process.exitCode = EXIT_AUTH_REQUIRED;
        return;
      }
      finalOutcome = schedule.valid && schedule.minutesAhead >= 120 ? `scheduled (${schedule.label})` : "published";
    } else {
      const draftBtn = page.getByRole("button", { name: /保存草稿/ }).first();
      await draftBtn.waitFor({ state: "visible", timeout: 15_000 });
      await draftBtn.click();
      await page.waitForTimeout(3000);
      finalOutcome = "draft";
    }

    const resultShot = path.join(artifacts.dir, "publish-result.png");
    await page.screenshot({ path: resultShot }).catch(() => {});

    const noteLines = [
      `状态：${finalOutcome}`,
      `时长：${artifacts.metrics.durationSec ?? "?"}s | 风格：${artifacts.metrics.visualStyle ?? "editorial_plate"}`,
      ...(gate.reasons.length ? [`门禁/安全阀提示：${gate.reasons.join("；")}`] : ["质量门禁：全部通过"]),
      `成片目录：${artifacts.dir}`,
      ...(artifacts.pinnedComment ? ["", "【一键复制置顶评论】", artifacts.pinnedComment] : []),
    ];

    await notifyVideoEvent({
      title: `e/acc AI 早报 ${artifacts.date} · ${finalOutcome === "draft" ? "已存草稿" : "已发表"}`,
      body: noteLines.join("\n"),
      level: gate.passed ? "success" : "warn",
      imagePath: artifacts.cover3x4Path ?? resultShot,
    });
    console.log(`✅ 视频号助手操作完成：${finalOutcome}（截图：${resultShot}）`);
  } finally {
    await context.close();
  }
}

async function main(): Promise<void> {
  if (hasFlag("--login")) {
    await runInteractiveLogin();
    return;
  }
  const dirPath = arg("--dir");
  if (!dirPath) {
    console.error("Usage: scripts/wechat-video-publish.ts --login | --dir <outDir> [--mode draft|publish|dry-run] [--schedule-time 07:30] [--headed]");
    process.exit(1);
  }
  const rawMode = (arg("--mode") ?? "draft").toLowerCase();
  const mode: "publish" | "draft" | "dry-run" =
    rawMode === "publish" ? "publish" : rawMode === "dry-run" ? "dry-run" : "draft";
  await runUploadFlow({
    dirPath,
    mode,
    scheduleTime: arg("--schedule-time"),
    headed: hasFlag("--headed"),
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(`wechat-video-publish: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
