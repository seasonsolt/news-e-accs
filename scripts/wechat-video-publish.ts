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
//   npm run wechat-video:stage-today
//   npm run wechat-video:publish -- --dir ~/Movies/e-acc-daily/2026-12-08 [--mode draft|publish|dry-run] [--schedule-time 07:30] [--headed] [--wait-login] [--telegram-live-login] [--human-approved]
//   node --env-file-if-exists=.env scripts/wechat-video-publish.ts --login-live --telegram-live-login
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { chromium, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { beijingAt, beijingDate, beijingIso } from "@aihot/contracts/time";
import { sanitizeWechatShortTitle } from "@aihot/contracts/wechat-video";
import { notifyVideoEvent, sendTelegramDirect } from "./wechat-video-notify.ts";

export const EXIT_AUTH_REQUIRED = 20;
export const CHANNELS_HOME_URL = "https://channels.weixin.qq.com/platform";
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
  /** Set by the 「AI 一问」 renderer (scripts/question-video.ts): its series name, cover headline and the episode in three lines. */
  series?: string;
  coverHeadline?: string;
  question?: string;
  answer?: string;
  takeaway?: string;
  qualityScore?: number | null;
  alignmentCoverage?: number;
  qaWarnings?: string[];
  factCheck?: { needsReview: number } | null;
  visualQa?: { ok: boolean } | null;
  speakerConsistency?: { refF0Hz?: number | null; maxDeviationPct?: number | null };
  loudness?: { inputI?: number; targetI?: number; targetTp?: number; outputI?: number; outputTp?: number };
  pacing?: { hookSec: number; note: string };
}

export interface PublishGateResult {
  passed: boolean;
  hardPassed: boolean;
  humanApproved: boolean;
  reasons: string[];
  effectiveAction: "dry-run" | "draft" | "publish";
  safetyValveEnabled: boolean;
}

export interface PublishGateOptions {
  humanApproved?: boolean;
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
  options: PublishGateOptions = {},
): PublishGateResult {
  const safetyValveEnabled = process.env.WECHAT_VIDEO_AUTOPUBLISH_ENABLED === "true";
  const humanApproved = Boolean(options.humanApproved);
  const hardReasons: string[] = [];
  const softReasons: string[] = [];

  // Hard file-existence invariants — NEVER bypassed even with --human-approved.
  if (!artifacts.videoPath) hardReasons.push("缺少成片 MP4");
  if (!artifacts.cover3x4Path) hardReasons.push("缺少 3:4 封面 cover-3x4.png");
  if (!artifacts.caption.trim()) hardReasons.push("缺少描述文案 caption.txt");

  // Soft automated QA checks — strictly block unattended 07:10 auto-publish, overridable after human review.
  const cleanCheck = artifacts.checkText.trim();
  if (!cleanCheck) softReasons.push("缺少成片自检结果 check.txt");
  if (!artifacts.metrics.visualQa?.ok) softReasons.push("画面质检缺失或未通过");
  const pending = artifacts.metrics.factCheck?.needsReview;
  if (pending !== 0) softReasons.push(pending == null ? "缺少事实核对结果" : `有 ${pending} 项事实待复核`);
  if (cleanCheck && cleanCheck !== "没有发现问题。") {
    softReasons.push(`check.txt 含告警：${cleanCheck.slice(0, 140)}`);
  }
  if (Array.isArray(artifacts.metrics.qaWarnings) && artifacts.metrics.qaWarnings.length > 0) {
    softReasons.push(`qaWarnings 非空（${artifacts.metrics.qaWarnings.length} 条）`);
  }
  if (typeof artifacts.metrics.qualityScore === "number" && artifacts.metrics.qualityScore < 85) {
    softReasons.push(`分镜质量分 ${artifacts.metrics.qualityScore} < 85 门槛`);
  }
  if (typeof artifacts.metrics.durationSec === "number" && artifacts.metrics.durationSec < 10) {
    softReasons.push(`视频时长异常偏短（${artifacts.metrics.durationSec}s）`);
  }
  const maxF0 = artifacts.metrics.speakerConsistency?.maxDeviationPct;
  if (typeof maxF0 === "number" && maxF0 > 25) {
    softReasons.push(`说话人 F0 偏移超阈值（${maxF0}% > 25%）`);
  }

  const hardPassed = hardReasons.length === 0;
  const passed = hardPassed && softReasons.length === 0;
  const reasons = [...hardReasons, ...softReasons];

  let effectiveAction: "dry-run" | "draft" | "publish";
  if (requestedMode === "dry-run") {
    // When --human-approved is passed with --mode dry-run, report the resolved human-approved action
    // (simulating the Telegram owner-tap publish decision without ever launching a browser).
    effectiveAction = humanApproved ? (hardPassed ? "publish" : "draft") : "dry-run";
  } else if (requestedMode === "draft") {
    effectiveAction = "draft";
  } else if (!safetyValveEnabled) {
    effectiveAction = "draft";
    reasons.push("安全阀 WECHAT_VIDEO_AUTOPUBLISH_ENABLED 未设为 true（已降级为保存草稿）");
  } else if (!hardPassed) {
    effectiveAction = "draft";
  } else if (!passed && !humanApproved) {
    effectiveAction = "draft";
  } else {
    effectiveAction = "publish";
  }

  return { passed, hardPassed, humanApproved, reasons, effectiveAction, safetyValveEnabled };
}

/** Resolves all rendered artifacts inside `--dir` and validates MP4 + caption presence. */
export async function loadPublishArtifacts(dirPath: string): Promise<PublishArtifacts> {
  const dir = expand(dirPath);
  const entries = await readdir(dir).catch(() => [] as string[]);
  const mp4 = entries.find((f) => /^AI(?:早报|一问)-\d{4}-\d{2}-\d{2}\.mp4$/.test(f)) ?? entries.find((f) => f.endsWith(".mp4"));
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

  // WeChat Channels short title: strictly 6–16 characters, official punctuation whitelist only.
  const rawHook = metrics.coverHeadline ?? metrics.coverHookHeadline ?? captionRaw.split("\n")[0] ?? "";
  const shortTitle = sanitizeWechatShortTitle(rawHook, date, metrics.series?.replace(/\s+/g, ""));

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

/** Pure text detector for WeChat Channels login, multi-device kick-out, or CAPTCHA prompts. */
export function detectAuthTextBlock(bodyText: string): string | null {
  if (/账号已在其他设备登录/.test(bodyText)) {
    return "账号已在其他设备登录（需要重新扫码）";
  }
  if (/微信扫码登录|扫码登录视频号|请使用微信扫一扫|登录已过期|使用手机微信扫码.{0,24}重新登录/.test(bodyText)) {
    return "页面要求微信扫码登录";
  }
  if (/安全验证|拖动下方滑块|点击图中|人机验证|captcha|verify you are human/i.test(bodyText)) {
    return "页面触发安全验证/人机校验";
  }
  return null;
}

/** Detects login redirect, in-page login modal overlay (`.login-modal-wrap`), QR prompt, or CAPTCHA without bypassing it. */
export async function detectAuthOrCaptchaBlock(page: Page): Promise<string | null> {
  const url = page.url();
  if (/\/login\b|passport|oauth/i.test(url)) {
    return `已重定向至登录页 (${url})`;
  }
  const modalLocators = [
    page.locator(".login-modal-wrap").first(),
    page.locator("wujie-app").locator(".login-modal-wrap").first(),
  ];
  for (const modal of modalLocators) {
    if (await modal.isVisible().catch(() => false)) {
      const modalText = (await modal.innerText().catch(() => "")).replace(/\s+/g, " ").trim();
      return detectAuthTextBlock(modalText) ?? "页面弹出微信扫码登录弹窗";
    }
  }
  const outerText = await page.locator("body").innerText().catch(() => "");
  const shadowText = await page.locator("wujie-app").innerText().catch(() => "");
  return detectAuthTextBlock(`${outerText}\n${shadowText}`);
}

/** Resolves creator original-declaration settings (enabled by default for ad-revenue eligibility). */
export function resolveOriginalDeclarationConfig(env: NodeJS.ProcessEnv = process.env): {
  enabled: boolean;
  originalType: string;
  fallbackTypes: string[];
} {
  const raw = (env.WECHAT_VIDEO_DECLARE_ORIGINAL ?? "true").trim().toLowerCase();
  const enabled = raw !== "false" && raw !== "0" && raw !== "off" && raw !== "no";
  const originalType = (env.WECHAT_VIDEO_ORIGINAL_TYPE ?? "科技").trim() || "科技";
  const fallbackTypes = [
    ...new Set([originalType, "科技", "科技数码", "科技科普", "知识", "知识科普", "资讯", "财经", "其他"]),
  ];
  return { enabled, originalType, fallbackTypes };
}

export interface PublishStatusRecord {
  date: string;
  updatedAt: string;
  requestedMode: "publish" | "draft" | "dry-run";
  effectiveAction: "dry-run" | "draft" | "publish";
  status: "dry-run" | "draft" | "published" | "scheduled" | "auth_required" | "failed";
  detail: string;
  qualityGatePassed: boolean;
  safetyValveEnabled: boolean;
  gateReasons: string[];
  shortTitle: string;
  declaredOriginal?: boolean;
  originalType?: string | null;
  videoPath: string;
  cover3x4Path: string | null;
  screenshotPath: string | null;
  profileDir: string;
}

async function writePublishStatus(dir: string, record: PublishStatusRecord): Promise<void> {
  await writeFile(path.join(dir, "publish-status.json"), `${JSON.stringify(record, null, 2)}\n`, "utf8").catch(() => {});
}

export async function launchPersistentChannelsContext(profileDir: string, headless: boolean): Promise<BrowserContext> {
  const baseOpts = {
    headless,
    viewport: { width: 1440, height: 960 },
    locale: "zh-CN",
  };
  try {
    return await chromium.launchPersistentContext(profileDir, baseOpts);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/Executable doesn't exist|browserType\.launchPersistentContext/i.test(msg)) {
      return await chromium.launchPersistentContext(profileDir, { ...baseOpts, channel: "chrome" });
    }
    throw err;
  }
}

/** Real visibility wait — Playwright's `isVisible()` returns immediately and ignores `{ timeout }`. */
export async function waitVisible(locator: ReturnType<Page["locator"]>, timeoutMs: number): Promise<boolean> {
  return locator.waitFor({ state: "visible", timeout: timeoutMs }).then(() => true).catch(() => false);
}

/** Races WeChat Channels' SPA boot after goto: waits up to timeoutMs for login redirect/QR OR wujie-app ready. */
export async function waitForChannelsBoot(
  page: Page,
  timeoutMs = 18_000,
): Promise<{ state: "auth_block"; reason: string } | { state: "dashboard" } | { state: "create" } | { state: "timeout" }> {
  const deadline = Date.now() + timeoutMs;
  const root = page.locator("wujie-app");
  while (Date.now() < deadline) {
    const authBlock = await detectAuthOrCaptchaBlock(page);
    if (authBlock) return { state: "auth_block", reason: authBlock };
    const hasFile = await root.locator('input[type="file"][accept*="video"]').count().catch(() => 0);
    if (hasFile > 0) return { state: "create" };
    const hasCreateBtn = await root.locator("button", { hasText: "发表视频" }).first().isVisible().catch(() => false);
    if (hasCreateBtn) return { state: "dashboard" };
    await page.waitForTimeout(750);
  }
  const finalAuth = await detectAuthOrCaptchaBlock(page);
  if (finalAuth) return { state: "auth_block", reason: finalAuth };
  return { state: "timeout" };
}

export function resolveProfileDir(): string {
  return expand(process.env.WECHAT_VIDEO_CHANNELS_PROFILE ?? "~/.local/share/e-acc-video/channels-profile");
}

/** Waits until WeChat Channels' live login QR image/iframe has actually painted (never snaps a spinner). */
async function captureLiveQrScreenshot(page: Page, qrPath: string): Promise<void> {
  await mkdir(path.dirname(qrPath), { recursive: true });
  await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => {});

  // Wait up to 8s for a visible QR image, canvas, modal dialog, or login iframe with crisp card dimensions.
  const deadline = Date.now() + 8_000;
  let qrClip: { x: number; y: number; width: number; height: number } | null = null;
  const qrSelectors = [
    ".login-modal-wrap .weui-desktop-dialog",
    '.login-modal-wrap [class*="modal-content"]',
    '.login-modal-wrap [class*="dialog"]',
    ".login-modal-wrap img",
    ".login-modal-wrap canvas",
    ".login-modal-wrap iframe",
    'iframe[src*="login"]',
    'iframe[src*="qr"]',
    "iframe",
    "img.qrcode",
    'img[src*="qr"]',
    "canvas",
  ];
  while (Date.now() < deadline) {
    for (const sel of qrSelectors) {
      const candidates = [page.locator(sel).first(), page.locator("wujie-app").locator(sel).first()];
      for (const loc of candidates) {
        if (!(await loc.isVisible().catch(() => false))) continue;
        const box = await loc.boundingBox().catch(() => null);
        if (box && box.width >= 160 && box.width <= 760 && box.height >= 160 && box.height <= 760) {
          qrClip = box;
          break;
        }
      }
      if (qrClip) break;
    }
    if (qrClip) break;
    await page.waitForTimeout(500);
  }
  // Give the QR bitmap inside the frame/img 2.5s to finish rendering crisply.
  await page.waitForTimeout(2500);

  if (qrClip) {
    const vp = page.viewportSize() ?? { width: 1440, height: 960 };
    const pad = 28;
    const x = Math.max(0, Math.floor(qrClip.x - pad));
    const y = Math.max(0, Math.floor(qrClip.y - pad));
    const width = Math.min(vp.width - x, Math.ceil(qrClip.width + pad * 2));
    const height = Math.min(vp.height - y, Math.ceil(qrClip.height + pad * 2));
    if (width >= 180 && height >= 180) {
      await page.screenshot({ path: qrPath, clip: { x, y, width, height } });
      return;
    }
  }
  await page.screenshot({ path: qrPath, fullPage: false });
}

/**
 * Keeps the LIVE browser context open on channels.weixin.qq.com/login.html, sends a real-time QR screenshot
 * to Telegram, and waits up to 150s for the genuine owner to scan & confirm on WeChat (zero auth/CAPTCHA bypass).
 */
export async function performTelegramLiveQrLogin(options: {
  page: Page;
  qrPath: string;
  promptCaption: string;
  successMessage: string;
  timeoutMs?: number;
}): Promise<{ ok: true; state: "dashboard" | "create" } | { ok: false; reason: string }> {
  const { page, qrPath, promptCaption, successMessage } = options;
  const timeoutMs = options.timeoutMs ?? 150_000;

  // Never attempt QR login flow on a CAPTCHA / anti-bot screen.
  const initBlock = await detectAuthOrCaptchaBlock(page);
  if (initBlock && /安全验证|人机校验/.test(initBlock)) {
    return { ok: false, reason: initBlock };
  }

  await captureLiveQrScreenshot(page, qrPath);
  const sent = await sendTelegramDirect({ text: promptCaption, imagePath: qrPath });
  if (!sent?.ok) {
    return { ok: false, reason: `发送实时登录二维码至 Telegram 失败（${sent?.detail ?? "未配置 TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID"}）` };
  }
  console.log(`已发送实时登录二维码至 Telegram（${qrPath}），保持当前浏览器在线等待扫码（最长 ${Math.round(timeoutMs / 1000)}s）…`);

  const deadline = Date.now() + timeoutMs;
  const root = page.locator("wujie-app");
  while (Date.now() < deadline) {
    await page.waitForTimeout(2000);
    const url = page.url();
    const isOnPlatform = url.includes("/platform") && !/\/login\b|passport|oauth/i.test(url);
    if (isOnPlatform) {
      const curBlock = await detectAuthOrCaptchaBlock(page);
      const hasFile = await root.locator('input[type="file"][accept*="video"]').count().catch(() => 0);
      const hasDashboard = await root.locator("button", { hasText: "发表视频" }).first().isVisible().catch(() => false);
      if (!curBlock && (hasDashboard || hasFile > 0)) {
        // Flush persistent cookies cleanly to channels-profile on disk before proceeding.
        await page.waitForTimeout(2500);
        console.log("✅ 实时二维码扫码登录成功，已保存持久化登录态。");
        await sendTelegramDirect({ text: successMessage }).catch(() => {});
        return { ok: true, state: hasFile > 0 ? "create" : "dashboard" };
      }
    }
    // Detect if the live QR code itself expired on the login page, login iframe, or in-page `.login-modal-wrap`.
    let qrExpired = false;
    for (const f of page.frames()) {
      const txt = await f.locator("body").innerText().catch(() => "");
      if (/二维码已失效|二维码过期|点击刷新/.test(txt)) {
        qrExpired = true;
        break;
      }
    }
    if (!qrExpired) {
      const modalTxt = (
        await page.locator(".login-modal-wrap").first().innerText().catch(() => "")
        || await root.locator(".login-modal-wrap").first().innerText().catch(() => "")
      );
      if (/二维码已失效|二维码过期|点击刷新/.test(modalTxt)) qrExpired = true;
    }
    if (qrExpired) {
      await sendTelegramDirect({ text: "⏱️ 实时二维码已失效，随时发送 /wx_login（或直接回复「扫码登录」）即可获取新码。" }).catch(() => {});
      return { ok: false, reason: "实时二维码已失效" };
    }
  }

  await sendTelegramDirect({ text: "⏱️ 实时二维码已超时，随时发送 /wx_login（或直接回复「扫码登录」）即可获取新码。" }).catch(() => {});
  return { ok: false, reason: "实时二维码扫码超时（150 秒）" };
}

/** Standalone live-QR login mode for Telegram `/login` — refreshes channels-profile cookies remotely. */
async function runTelegramLiveLoginOnly(): Promise<void> {
  const profileDir = resolveProfileDir();
  await mkdir(profileDir, { recursive: true });
  const context = await launchPersistentChannelsContext(profileDir, true);
  try {
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto(CHANNELS_HOME_URL, { waitUntil: "domcontentloaded", timeout: 45_000 });
    const boot = await waitForChannelsBoot(page, 18_000);
    if (boot.state === "dashboard" || boot.state === "create") {
      console.log("✅ 视频号助手当前已处于登录状态，无需重新扫码。");
      await sendTelegramDirect({
        text: "✅ 视频号登录态当前有效（无需重新扫码），可直接点击「✅ 立即发表」或发送 /latest。",
      }).catch(() => {});
      return;
    }
    const qrPath = path.join(profileDir, "live-login-qr.png");
    const res = await performTelegramLiveQrLogin({
      page,
      qrPath,
      promptCaption:
        "📱 请在 2 分钟内用微信扫描此【实时二维码】并点「确认登录」。mini 浏览器保持在线等待中，扫完后会自动保存视频号登录态…",
      successMessage: "✅ 登录态已刷新并保存至 Mac mini！随时点击「✅ 立即发表」或发送 /latest 即可发布。",
      timeoutMs: 150_000,
    });
    if (!res.ok) {
      console.error(`wechat-video-publish: ${res.reason}`);
      process.exitCode = EXIT_AUTH_REQUIRED;
    }
  } finally {
    await context.close();
  }
}

async function runInteractiveLogin(): Promise<void> {
  const profileDir = resolveProfileDir();
  await mkdir(profileDir, { recursive: true });
  console.log(`正在打开视频号助手登录窗口（持久化目录：${profileDir}）…`);
  console.log("请用微信扫描页面二维码登录；进入发表页面后会自动保存登录态并退出。");

  const context = await launchPersistentChannelsContext(profileDir, false);
  try {
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto(CHANNELS_HOME_URL, { waitUntil: "domcontentloaded", timeout: 45_000 });

    const deadline = Date.now() + 5 * 60_000;
    while (Date.now() < deadline) {
      await page.waitForTimeout(2000);
      const block = await detectAuthOrCaptchaBlock(page);
      const root = page.locator("wujie-app");
      const hasDashboardCreate = await root.locator("button", { hasText: "发表视频" }).first().isVisible().catch(() => false);
      const hasFileInput = await root.locator('input[type="file"]').count().catch(() => 0);
      if (!block && (hasDashboardCreate || hasFileInput > 0) && page.url().includes("/platform")) {
        console.log("✅ 检测到视频号助手已登录，正在保存持久化会话…");
        await page.waitForTimeout(2500);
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
  waitLogin: boolean;
  telegramLiveLogin: boolean;
  humanApproved: boolean;
}): Promise<void> {
  const artifacts = await loadPublishArtifacts(options.dirPath);
  const gate = evaluatePublishGate(options.mode, artifacts, { humanApproved: options.humanApproved });
  const schedule = evaluateScheduleTime(options.scheduleTime);
  const origConfig = resolveOriginalDeclarationConfig();

  const summary = {
    date: artifacts.date,
    videoPath: artifacts.videoPath,
    cover3x4Path: artifacts.cover3x4Path,
    shortTitle: artifacts.shortTitle,
    captionChars: artifacts.caption.length,
    pinnedCommentChars: artifacts.pinnedComment.length,
    requestedMode: options.mode,
    effectiveAction: gate.effectiveAction,
    declareOriginal: origConfig.enabled,
    originalType: origConfig.enabled ? origConfig.originalType : null,
    qualityGatePassed: gate.passed,
    hardChecksPassed: gate.hardPassed,
    humanApproved: gate.humanApproved,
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
  const gateLabel = gate.passed ? "通过" : gate.humanApproved && gate.hardPassed ? "人工审片放行" : "降级草稿";
  console.log(`视频号助手上传开始：${artifacts.date}（动作：${gate.effectiveAction}，质量门禁：${gateLabel}）`);

  let isHeaded = options.headed;
  let context = await launchPersistentChannelsContext(profileDir, !isHeaded);

  try {
    let page = context.pages()[0] ?? await context.newPage();
    const recordAuthBlock = async (reason: string, titlePrefix = "视频号登录态需要续期", skipNotify = false) => {
      const shot = path.join(artifacts.dir, "auth-expired.png");
      await page.screenshot({ path: shot, fullPage: false }).catch(() => {});
      await writePublishStatus(artifacts.dir, {
        date: artifacts.date,
        updatedAt: beijingIso(Date.now()),
        requestedMode: options.mode,
        effectiveAction: gate.effectiveAction,
        status: "auth_required",
        detail: reason,
        qualityGatePassed: gate.passed,
        safetyValveEnabled: gate.safetyValveEnabled,
        gateReasons: gate.reasons,
        shortTitle: artifacts.shortTitle,
        videoPath: artifacts.videoPath,
        cover3x4Path: artifacts.cover3x4Path,
        screenshotPath: shot,
        profileDir,
      });
      if (!skipNotify) {
        await notifyVideoEvent({
          title: `${titlePrefix}（${artifacts.date}）`,
          body: `原因：${reason}\n请在 Telegram 发送 /wx_login 或直接回复「扫码登录」（或在 Mac mini 运行 npm run wechat-video:login）\n\n今日成片已就绪：${artifacts.videoPath}\n审核清单：${path.join(artifacts.dir, "REVIEW.md")}`,
          level: "warn",
          imagePath: artifacts.cover3x4Path ?? shot,
        });
      }
      console.error(`wechat-video-publish: ${reason}（诊断截图：${shot}）`);
      process.exitCode = EXIT_AUTH_REQUIRED;
    };

    // WeChat Channels boots its wujie-app micro-frontend asynchronously (often 5–10s on /platform).
    await page.goto(CHANNELS_HOME_URL, { waitUntil: "domcontentloaded", timeout: 45_000 });
    let boot = await waitForChannelsBoot(page, 18_000);

    // 1. Strict auth & CAPTCHA check — NEVER bypass!
    let authBlock = boot.state === "auth_block" ? boot.reason : null;
    let liveLoginAlreadyNotified = false;
    if (authBlock && options.telegramLiveLogin) {
      const actionVerb = gate.effectiveAction === "publish" ? "发表" : "存入草稿箱";
      const liveQrPath = path.join(artifacts.dir, "live-login-qr.png");
      const liveRes = await performTelegramLiveQrLogin({
        page,
        qrPath: liveQrPath,
        promptCaption:
          "📱 视频号登录已过期！请在 2 分钟内用微信扫描此【实时二维码】并点「确认登录」。mini 浏览器保持在线等待中，扫完后会自动保存登录态并继续完成发布…",
        successMessage: `✅ 扫码登录成功！正在自动上传并${actionVerb} ${artifacts.date}…`,
        timeoutMs: 150_000,
      });
      if (liveRes.ok) {
        boot = { state: liveRes.state };
        authBlock = null;
      } else {
        authBlock = liveRes.reason;
        liveLoginAlreadyNotified = true;
      }
    } else if (authBlock && options.waitLogin) {
      if (!isHeaded) {
        // Relaunch as a visible headed window so the owner can scan the real QR code directly.
        await context.close();
        isHeaded = true;
        context = await launchPersistentChannelsContext(profileDir, false);
        page = context.pages()[0] ?? await context.newPage();
        await page.goto(CHANNELS_HOME_URL, { waitUntil: "domcontentloaded", timeout: 45_000 });
      }
      console.log("检测到视频号登录态已过期，请用微信扫描当前浏览器窗口中的二维码（最长等待 3 分钟）…");
      const loginDeadline = Date.now() + 3 * 60_000;
      while (Date.now() < loginDeadline) {
        await page.waitForTimeout(2000);
        const curBlock = await detectAuthOrCaptchaBlock(page);
        const curRoot = page.locator("wujie-app");
        const hasDashboard = await curRoot.locator("button", { hasText: "发表视频" }).first().isVisible().catch(() => false);
        const hasFile = await curRoot.locator('input[type="file"][accept*="video"]').count().catch(() => 0);
        if (!curBlock && (hasDashboard || hasFile > 0) && page.url().includes("/platform")) {
          console.log("✅ 扫码登录成功，继续自动上传 MP4、3:4 封面与文案…");
          await page.waitForTimeout(2000);
          boot = hasFile > 0 ? { state: "create" } : { state: "dashboard" };
          authBlock = null;
          break;
        }
      }
      if (authBlock) {
        authBlock = "等待人工扫码登录超时（3 分钟）";
      }
    }

    if (authBlock) {
      await recordAuthBlock(authBlock, "视频号登录态需要续期", liveLoginAlreadyNotified);
      return;
    }

    // Enter /platform/post/create inside the wujie-app Shadow DOM.
    const root = page.locator("wujie-app");
    const videoInput = root.locator('input[type="file"][accept*="video"], input[type="file"]').first();
    if (boot.state !== "create") {
      const createBtn = root.locator("button", { hasText: "发表视频" }).first();
      if (await waitVisible(createBtn, 15_000)) {
        await createBtn.click();
        await page.waitForTimeout(2000);
        // Dismiss any optional "不保存" / "放弃" / "我知道了" modal if WeChat prompts on entering create.
        const dismissBtn = root.locator("button", { hasText: /^(我知道了|放弃|不保存)$/ }).first();
        if (await waitVisible(dismissBtn, 1500)) {
          await dismissBtn.click().catch(() => {});
          await page.waitForTimeout(800);
        }
      } else {
        const lateAuth = await detectAuthOrCaptchaBlock(page);
        if (lateAuth) {
          await recordAuthBlock(lateAuth);
          return;
        }
        await page.goto(CHANNELS_CREATE_URL, { waitUntil: "domcontentloaded", timeout: 45_000 });
        await page.waitForTimeout(4000);
      }
    }

    // 2. Upload MP4 via wujie-app video file input (re-checking auth cleanly before any timeout throw).
    try {
      await videoInput.waitFor({ state: "attached", timeout: 25_000 });
    } catch (waitErr) {
      const lateAuth = await detectAuthOrCaptchaBlock(page);
      if (lateAuth) {
        await recordAuthBlock(lateAuth);
        return;
      }
      const errShot = path.join(artifacts.dir, "publish-error.png");
      await page.screenshot({ path: errShot, fullPage: true }).catch(() => {});
      throw new Error(
        `未能在发表页找到视频上传控件（当前页面：${page.url()}，诊断截图：${errShot}）：${waitErr instanceof Error ? waitErr.message : String(waitErr)}`,
      );
    }
    await videoInput.setInputFiles(artifacts.videoPath);
    console.log(`  已提交 MP4 上传：${path.basename(artifacts.videoPath)}`);

    // Mid-flow auth recovery: handles in-page `.login-modal-wrap` ("账号已在其他设备登录") without losing form state!
    const recoverMidFlowAuth = async (stageLabel: string): Promise<"ok" | "reloaded" | "aborted"> => {
      const midBlock = await detectAuthOrCaptchaBlock(page);
      if (!midBlock) return "ok";
      if (options.telegramLiveLogin && !/安全验证|人机校验/.test(midBlock)) {
        const liveQrPath = path.join(artifacts.dir, "live-login-qr.png");
        const actionVerb = gate.effectiveAction === "publish" ? "发表" : "保存草稿";
        const liveRes = await performTelegramLiveQrLogin({
          page,
          qrPath: liveQrPath,
          promptCaption:
            `📱 视频号在「${stageLabel}」时弹出登录验证（${midBlock}）！请在 2 分钟内扫描此【实时二维码】确认，当前已填好的内容会保留，扫完后自动继续${actionVerb}…`,
          successMessage: `✅ 扫码重新登录成功！正在继续完成 ${artifacts.date} ${actionVerb}…`,
          timeoutMs: 150_000,
        });
        if (liveRes.ok) {
          if (liveRes.state === "create") return "ok";
          await sendTelegramDirect({
            text: `✅ 登录态已刷新，但视频号重新加载了首页（原表单已重置）。现在再点一次「✅ 立即发表」即可免扫码直接发出 ${artifacts.date}。`,
          }).catch(() => {});
          await recordAuthBlock("重新登录后表单页已重置，请再次点击发表（已保存最新登录态）", "视频号登录态已刷新", true);
          return "reloaded";
        }
        await recordAuthBlock(liveRes.reason, `视频号在${stageLabel}时登录中断`, true);
        return "aborted";
      }
      await recordAuthBlock(midBlock, `视频号在${stageLabel}时触发验证`);
      return "aborted";
    };

    /** Clicks a locator while detecting & recovering from a mid-flow `.login-modal-wrap` overlay intercepting pointer events. */
    const clickWithAuthRecovery = async (
      locator: Locator,
      stageLabel: string,
      clickOpts: { force?: boolean; timeout?: number } = {},
    ): Promise<boolean> => {
      const pre = await recoverMidFlowAuth(stageLabel);
      if (pre !== "ok") return false;
      try {
        await locator.click({ timeout: clickOpts.timeout ?? 15_000, ...(clickOpts.force ? { force: true } : {}) });
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const midBlock = await detectAuthOrCaptchaBlock(page);
        if (midBlock || /login-modal-wrap|intercepts pointer events/i.test(msg)) {
          const post = await recoverMidFlowAuth(stageLabel);
          if (post !== "ok") return false;
          await locator.click({ timeout: clickOpts.timeout ?? 15_000, ...(clickOpts.force ? { force: true } : {}) });
          return true;
        }
        throw err;
      }
    };

    // Wait for upload/transcode completion: 保存草稿 enabled AND cover .edit-btn visible (up to 4 minutes).
    const uploadDeadline = Date.now() + 4 * 60_000;
    while (Date.now() < uploadDeadline) {
      await page.waitForTimeout(2500);
      const midAuth = await recoverMidFlowAuth("上传视频");
      if (midAuth !== "ok") return;
      const draftBtn = root.locator("button", { hasText: /^保存草稿$/ }).first();
      const draftCls = await draftBtn.getAttribute("class").catch(() => null);
      const draftDisabled = await draftBtn.isDisabled().catch(() => true);
      const draftReady = Boolean(draftCls !== null && !draftDisabled && !draftCls.includes("disabled"));
      const coverReady = await root.locator(".edit-btn").first().isVisible().catch(() => false);
      if (draftReady && coverReady) {
        console.log("  MP4 上传与封面预览就绪。");
        break;
      }
    }

    // 3. Upload dedicated 3:4 cover (`cover-3x4.png`) via 编辑封面 modal.
    if (artifacts.cover3x4Path) {
      const editCoverBtn = root.locator(".edit-btn").first();
      if (await waitVisible(editCoverBtn, 8_000)) {
        // The cover preview <img> overlays .edit-btn; force-clicking opens the 编辑封面 dialog cleanly.
        if (!(await clickWithAuthRecovery(editCoverBtn, "编辑封面", { force: true }))) return;
        await page.waitForTimeout(1500);
        const uploadTab = root.locator(".text-wrap", { hasText: "上传封面" }).first();
        if (await waitVisible(uploadTab, 4_000)) {
          if (!(await clickWithAuthRecovery(uploadTab, "切换上传封面", { force: true }))) return;
          await page.waitForTimeout(800);
        }
        const imgInput = root.locator('input[type="file"][accept*="image"]').first();
        if (await imgInput.count()) {
          await imgInput.setInputFiles(artifacts.cover3x4Path);
          await page.waitForTimeout(2500);
          const confirmBtn = root.locator("button.weui-desktop-btn_primary", { hasText: /^确认$/ }).first();
          await confirmBtn.waitFor({ state: "visible", timeout: 15_000 });
          if (!(await clickWithAuthRecovery(confirmBtn, "确认 3:4 封面"))) return;
          await page.waitForTimeout(2500);
          console.log(`  已上传并确认 3:4 封面：${path.basename(artifacts.cover3x4Path)}`);
        }
      }
    }

    // 4. Fill description (`caption.txt`) & short title (`coverHookHeadline`).
    if (artifacts.caption) {
      const editor = root.locator('.input-editor[data-placeholder="添加描述"], .input-editor').first();
      if (await waitVisible(editor, 8_000)) {
        if (!(await clickWithAuthRecovery(editor, "填写视频描述"))) return;
        await page.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A").catch(() => {});
        await page.keyboard.press("Backspace").catch(() => {});
        await page.keyboard.insertText(artifacts.caption);
        await page.waitForTimeout(500);
        console.log(`  已填入视频描述（${artifacts.caption.length} 字）。`);
      }
    }
    // Collect ONLY visible inline form errors or visible dialogs (ignores hidden leave-guard dialogs).
    const collectVisibleFormErrors = async (): Promise<string[]> => {
      const messages = new Set<string>();
      const errSelectors = [
        ".weui-desktop-form__error",
        ".form-item-error",
        '[class*="error-tip"]',
        '[class*="err-tip"]',
        '[class*="form-error"]',
        '[class*="short-title"] [class*="err"]',
        '[class*="short-title"] [class*="error"]',
      ];
      for (const sel of errSelectors) {
        const loc = root.locator(sel);
        const count = await loc.count().catch(() => 0);
        for (let i = 0; i < Math.min(count, 6); i += 1) {
          const item = loc.nth(i);
          if (await item.isVisible().catch(() => false)) {
            const txt = (await item.innerText().catch(() => "")).replace(/\s+/g, " ").trim();
            if (txt) messages.add(txt);
          }
        }
      }
      const shadowText = await root.innerText().catch(() => "");
      for (const line of shadowText.split("\n").map((l) => l.trim()).filter(Boolean)) {
        if (/标题包含特殊字符|符号仅支持|短标题.*字|不能超过|至少需要|请先上传|视频转码中|上传失败/.test(line)) {
          messages.add(line.slice(0, 160));
        }
      }
      const dialogs = root.locator(".weui-desktop-dialog");
      const dialogCount = await dialogs.count().catch(() => 0);
      for (let i = 0; i < Math.min(dialogCount, 4); i += 1) {
        const dlg = dialogs.nth(i);
        if (await dlg.isVisible().catch(() => false)) {
          const txt = (await dlg.innerText().catch(() => "")).replace(/\s+/g, " ").trim();
          if (txt) messages.add(txt.slice(0, 180));
        }
      }
      return [...messages];
    };

    const isButtonEffectivelyDisabled = async (btn: Locator): Promise<boolean> => {
      if (await btn.isDisabled().catch(() => false)) return true;
      const cls = (await btn.getAttribute("class").catch(() => "")) ?? "";
      const ariaDisabled = (await btn.getAttribute("aria-disabled").catch(() => "")) ?? "";
      return /\b(weui-desktop-btn_disabled|disabled|is-disabled)\b/.test(cls) || ariaDisabled === "true";
    };

    const fillWithAuthRecovery = async (locator: Locator, value: string, stageLabel: string): Promise<boolean> => {
      const pre = await recoverMidFlowAuth(stageLabel);
      if (pre !== "ok") return false;
      try {
        await locator.fill(value, { timeout: 15_000 });
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const midBlock = await detectAuthOrCaptchaBlock(page);
        if (midBlock || /login-modal-wrap|intercepts pointer events/i.test(msg)) {
          const post = await recoverMidFlowAuth(stageLabel);
          if (post !== "ok") return false;
          await locator.fill(value, { timeout: 15_000 });
          return true;
        }
        throw err;
      }
    };

    let appliedShortTitle = artifacts.shortTitle;
    if (appliedShortTitle) {
      const shortInput = root.locator('input[placeholder*="填写短标题"], input[placeholder*="短标题"]').first();
      if (await waitVisible(shortInput, 6_000)) {
        if (!(await fillWithAuthRecovery(shortInput, appliedShortTitle, "填写短标题"))) return;
        await page.waitForTimeout(400);
        console.log(`  已填入短标题：${appliedShortTitle}`);

        // Self-heal once if WeChat Channels still flags a short-title validation error (e.g. policy update).
        const shortErrors = (await collectVisibleFormErrors()).filter((m) => /标题包含特殊字符|符号仅支持|短标题/.test(m));
        if (shortErrors.length > 0) {
          const ultraSafe = sanitizeWechatShortTitle(
            appliedShortTitle.replace(/[^0-9A-Za-z\u4e00-\u9fff ]/g, " "),
            artifacts.date,
            artifacts.metrics.series?.replace(/\s+/g, ""),
          );
          console.warn(`  检测到短标题校验告警（${shortErrors[0]}），自动降级为纯文本短标题：${ultraSafe}`);
          appliedShortTitle = ultraSafe;
          artifacts.shortTitle = ultraSafe;
          if (!(await fillWithAuthRecovery(shortInput, ultraSafe, "重填短标题"))) return;
          await page.waitForTimeout(400);
        }
      }
    }

    // 4b. Creator monetization: declare original (声明原创) by default for ad-revenue eligibility.
    //     Handles BOTH the inline checkbox AND WeChat Channels' secondary Original Declaration modal
    //     (原创类型 dropdown + 《视频号原创声明使用条款》 checkbox + 声明原创 confirm button).
    let declaredOriginal = false;
    let selectedOriginalType: string | null = null;
    let originalDeclarationAttempted = false;
    let originalNote = origConfig.enabled ? "未检测到原创开关" : "已关闭（WECHAT_VIDEO_DECLARE_ORIGINAL=false）";

    const findVisibleOriginalModal = async (): Promise<Locator | null> => {
      const modalSelectors = [
        "div.declare-original-dialog",
        '.weui-desktop-dialog:has-text("原创声明使用条款")',
        '.weui-desktop-dialog:has-text("原创类型")',
        '.weui-desktop-dialog:has-text("声明原创")',
        '[class*="declare-original"][class*="dialog"]',
        '[class*="original-proto"]',
      ];
      for (const sel of modalSelectors) {
        const loc = root.locator(sel).first();
        if (await loc.isVisible().catch(() => false)) {
          // Exclude the post-submit upsell modal ("直接发表" | "声明原创") which is handled separately.
          const hasDirectPub = await loc.locator("button", { hasText: /^直接发表$/ }).first().isVisible().catch(() => false);
          if (!hasDirectPub) return loc;
        }
      }
      return null;
    };

    const completeOriginalDeclarationModal = async (): Promise<{ ok: boolean; selectedType: string | null; note: string }> => {
      let modal = await findVisibleOriginalModal();
      if (!modal) {
        await page.waitForTimeout(700);
        modal = await findVisibleOriginalModal();
      }
      if (!modal) {
        return { ok: false, selectedType: null, note: "未弹出二级原创确认窗" };
      }

      let pickedType: string | null = null;
      // 1) Optional 原创类型 dropdown inside the modal
      const typeForm = modal.locator('div.original-type-form, [class*="original-type"], .weui-desktop-form__input-row:has-text("原创类型")').first();
      if (await typeForm.isVisible().catch(() => false)) {
        const trigger = typeForm.locator('.form-content, .weui-desktop-dropdown, input, [class*="select"], text=请选择').first();
        if (await trigger.isVisible().catch(() => false)) {
          await trigger.click({ force: true }).catch(() => {});
          await page.waitForTimeout(600);
          const listSelectors = [
            "ul.weui-desktop-dropdown__list li.weui-desktop-dropdown__list-ele",
            '[role="option"]',
            ".option-list-wrap > div",
            ".weui-desktop-dropdown__list-ele",
          ];
          outer: for (const desired of origConfig.fallbackTypes) {
            for (const listSel of listSelectors) {
              const exactOpt = root.locator(listSel).filter({ hasText: new RegExp(`^\\s*${desired}\\s*$`) }).first();
              if (await exactOpt.isVisible().catch(() => false)) {
                await exactOpt.click({ force: true }).catch(() => {});
                pickedType = desired;
                break outer;
              }
              const fuzzyOpt = root.locator(listSel, { hasText: desired }).first();
              if (await fuzzyOpt.isVisible().catch(() => false)) {
                pickedType = ((await fuzzyOpt.innerText().catch(() => desired)) || desired).trim().slice(0, 20);
                await fuzzyOpt.click({ force: true }).catch(() => {});
                break outer;
              }
            }
          }
          if (!pickedType) {
            // Fall back to the first visible dropdown option so the required dropdown doesn't block submit
            for (const listSel of listSelectors) {
              const firstOpt = root.locator(listSel).first();
              if (await firstOpt.isVisible().catch(() => false)) {
                pickedType = ((await firstOpt.innerText().catch(() => "")) || origConfig.originalType).trim().slice(0, 20);
                await firstOpt.click({ force: true }).catch(() => {});
                break;
              }
            }
          }
          await page.waitForTimeout(500);
        }
      }

      // 2) Terms checkbox ("我已阅读并同意《视频号原创声明使用条款》")
      const termsCheckbox = modal.locator('input[type="checkbox"]').first();
      const termsLabel = modal.locator('label:has-text("我已阅读并同意"), label:has-text("原创声明"), .original-proto-wrapper label').first();
      const alreadyAgreed = (await termsCheckbox.isChecked().catch(() => false))
        || (await modal.locator("label.ant-checkbox-wrapper-checked, .weui-desktop-icon-checkbox_checked").count().catch(() => 0)) > 0;
      if (!alreadyAgreed) {
        if (await termsLabel.isVisible().catch(() => false)) {
          await termsLabel.click({ force: true }).catch(() => {});
        } else if (await termsCheckbox.count().catch(() => 0)) {
          await termsCheckbox.check({ force: true }).catch(async () => {
            await termsCheckbox.click({ force: true }).catch(() => {});
          });
        }
        await page.waitForTimeout(400);
      }

      // 3) Confirm button ("声明原创" / "确定")
      const confirmBtn = modal.locator('button:has-text("声明原创"), button.weui-desktop-btn_primary:has-text("确定"), button.weui-desktop-btn_primary:has-text("确认")').first();
      if (await waitVisible(confirmBtn, 3_000)) {
        const disabled = await isButtonEffectivelyDisabled(confirmBtn);
        if (!disabled) {
          if (!(await clickWithAuthRecovery(confirmBtn, "确认声明原创"))) {
            return { ok: false, selectedType: pickedType, note: "确认声明原创时触发登录中断" };
          }
          await page.waitForTimeout(1000);
        }
      }

      // 4) Verify modal closed; if still stuck open, dismiss cleanly so publish is never deadlocked!
      const stillOpen = await findVisibleOriginalModal();
      if (stillOpen) {
        const closeBtn = stillOpen.locator('button:has-text("取消"), .weui-desktop-dialog__close-btn, [aria-label="Close"]').first();
        if (await closeBtn.isVisible().catch(() => false)) {
          await closeBtn.click({ force: true }).catch(() => {});
        } else {
          await page.keyboard.press("Escape").catch(() => {});
        }
        await page.waitForTimeout(500);
        return { ok: false, selectedType: pickedType, note: "原创确认弹窗未能自动提交，已安全关闭并继续发布" };
      }

      return { ok: true, selectedType: pickedType ?? origConfig.originalType, note: "二级弹窗确认成功" };
    };

    const isOriginalCheckedOnForm = async (): Promise<boolean> => {
      const checkedSelectors = [
        'div.declare-original-checkbox input[type="checkbox"]:checked',
        'div.declare-original-checkbox label.ant-checkbox-wrapper-checked',
        'label:has-text("声明后，作品将展示原创标记") input[type="checkbox"]:checked',
        'label:has-text("视频为原创") input[type="checkbox"]:checked',
      ];
      for (const sel of checkedSelectors) {
        if ((await root.locator(sel).count().catch(() => 0)) > 0) return true;
      }
      const shadowTxt = await root.innerText().catch(() => "");
      return /已声明原创|原创权益已开启/.test(shadowTxt);
    };

    if (origConfig.enabled) {
      originalDeclarationAttempted = true;
      if (await isOriginalCheckedOnForm()) {
        declaredOriginal = true;
        selectedOriginalType = origConfig.originalType;
        originalNote = "表单已处于原创声明状态";
        console.log("  检测到表单已勾选「声明原创」。");
      } else {
        const checkboxCandidates = [
          root.locator('div.declare-original-checkbox input[type="checkbox"]').first(),
          root.locator('label:has-text("声明后，作品将展示原创标记") input[type="checkbox"]').first(),
          root.locator('label:has-text("声明后，作品将展示原创标记")').first(),
          root.locator('label:has-text("视频为原创") input[type="checkbox"]').first(),
          root.locator("div.declare-original-checkbox").first(),
          root.getByText(/声明后，作品将展示原创标记/).first(),
        ];
        let targetCheckbox: Locator | null = null;
        for (const cand of checkboxCandidates) {
          if (await cand.isVisible().catch(() => false)) {
            const disabled = await cand.isDisabled().catch(() => false);
            if (!disabled) {
              targetCheckbox = cand;
              break;
            }
            originalNote = "声明原创复选框当前不可用（可能未满足时长或账号原创资格）";
          }
        }
        if (targetCheckbox) {
          if (!(await clickWithAuthRecovery(targetCheckbox, "勾选声明原创", { force: true }))) return;
          await page.waitForTimeout(900);
          const modalRes = await completeOriginalDeclarationModal();
          if (modalRes.ok) {
            declaredOriginal = true;
            selectedOriginalType = modalRes.selectedType;
            originalNote = `已声明原创（${modalRes.selectedType ?? origConfig.originalType}）`;
            console.log(`  已勾选并确认「声明原创」（类型：${selectedOriginalType}）。`);
          } else if (await isOriginalCheckedOnForm()) {
            declaredOriginal = true;
            selectedOriginalType = origConfig.originalType;
            originalNote = "已直接勾选声明原创";
            console.log("  已勾选「声明原创」（无二级弹窗）。");
          } else {
            originalNote = modalRes.note;
            console.warn(`  未能完成「声明原创」勾选（${modalRes.note}），继续后续流程。`);
          }
        } else {
          console.log(`  跳过「声明原创」：${originalNote}。`);
        }
      }
    }

    // Helper: handles post-submit confirmation modals (e.g. 声明原创的视频有机会获得广告分成 -> 声明原创 / 直接发表)
    // and strictly verifies that submission actually left /platform/post/create (zero false-positive "published").
    const handlePostSubmitAndVerify = async (
      action: "publish" | "draft",
    ): Promise<{ ok: true; reason: string } | { ok: false; authBlock?: string; retrySubmit?: boolean; reason: string }> => {
      const tryConfirmModal = async (): Promise<{ clicked: string; retrySubmit?: boolean } | null> => {
        if (action === "publish") {
          // 1) Specific WeChat Channels post-publish prompt: "声明原创的视频有机会获得广告分成"
          //    Buttons: 不再提醒 | 直接发表 | 声明原创
          const directPub = root.locator("button", { hasText: /^直接发表$/ }).first();
          const declareBtn = root.locator("button", { hasText: /^声明原创$/ }).first();
          if (await directPub.isVisible().catch(() => false)) {
            if (
              origConfig.enabled
              && !declaredOriginal
              && !originalDeclarationAttempted
              && (await declareBtn.isVisible().catch(() => false))
              && !(await declareBtn.isDisabled().catch(() => true))
            ) {
              originalDeclarationAttempted = true;
              await declareBtn.click();
              console.log("  已点击弹窗按钮「声明原创」（WECHAT_VIDEO_DECLARE_ORIGINAL=true）。");
              await page.waitForTimeout(900);
              const modalRes = await completeOriginalDeclarationModal();
              if (modalRes.ok) {
                declaredOriginal = true;
                selectedOriginalType = modalRes.selectedType;
                originalNote = `已通过发表前提示声明原创（${modalRes.selectedType ?? origConfig.originalType}）`;
                return { clicked: "声明原创", retrySubmit: true };
              }
              return { clicked: "声明原创" };
            }
            await directPub.click();
            console.log("  已点击弹窗按钮「直接发表」。");
            return { clicked: "直接发表" };
          }
          // 2) Other publish confirmation dialogs
          for (const pattern of [/^确认发表$/, /^继续发表$/, /^仍然发表$/]) {
            const btn = root.locator("button", { hasText: pattern }).first();
            if ((await btn.isVisible().catch(() => false)) && !(await btn.isDisabled().catch(() => true))) {
              const label = (await btn.innerText().catch(() => "")).trim();
              await btn.click();
              console.log(`  已点击确认弹窗按钮「${label}」。`);
              return { clicked: label };
            }
          }
          // 3) Primary confirm button inside an open .weui-desktop-dialog
          const dialogConfirm = root.locator(".weui-desktop-dialog button.weui-desktop-btn_primary", { hasText: /^(确定|确认|直接发表|继续发表)$/ }).first();
          if ((await dialogConfirm.isVisible().catch(() => false)) && !(await dialogConfirm.isDisabled().catch(() => true))) {
            const label = (await dialogConfirm.innerText().catch(() => "")).trim();
            await dialogConfirm.click();
            console.log(`  已点击弹窗主按钮「${label}」。`);
            return { clicked: label };
          }
        } else {
          // Draft save confirmation modal if one ever appears
          const dialogConfirm = root.locator(".weui-desktop-dialog button.weui-desktop-btn_primary", { hasText: /^(确定|确认|保存|保存草稿)$/ }).first();
          if ((await dialogConfirm.isVisible().catch(() => false)) && !(await dialogConfirm.isDisabled().catch(() => true))) {
            const label = (await dialogConfirm.innerText().catch(() => "")).trim();
            await dialogConfirm.click();
            console.log(`  已点击草稿弹窗按钮「${label}」。`);
            return { clicked: label };
          }
        }
        return null;
      };

      // Phase A: watch up to 6s for an immediate post-click modal (handling up to 2 chained confirmations)
      let modalsClicked = 0;
      const modalWindowEnd = Date.now() + 6_000;
      while (Date.now() < modalWindowEnd && modalsClicked < 2) {
        await page.waitForTimeout(1000);
        const block = await detectAuthOrCaptchaBlock(page);
        if (block) return { ok: false, authBlock: block, reason: block };
        if (!page.url().includes("/platform/post/create")) {
          return { ok: true, reason: `页面已跳转至 ${page.url()}` };
        }
        const modalAct = await tryConfirmModal();
        if (modalAct) {
          modalsClicked += 1;
          await page.waitForTimeout(1500);
          if (modalAct.retrySubmit && page.url().includes("/platform/post/create")) {
            return { ok: false, retrySubmit: true, reason: "已完成原创声明弹窗，需重新点击发表" };
          }
        }
      }

      // Phase B: strictly verify submission succeeded within 20s (URL left /platform/post/create OR success toast with form closed)
      const verifyDeadline = Date.now() + 20_000;
      while (Date.now() < verifyDeadline) {
        const block = await detectAuthOrCaptchaBlock(page);
        if (block) return { ok: false, authBlock: block, reason: block };

        const url = page.url();
        if (url.includes("/platform") && !url.includes("/platform/post/create")) {
          return { ok: true, reason: `页面已跳转至 ${url}` };
        }

        // Catch any delayed confirmation modal that appeared after Phase A
        if (modalsClicked < 3) {
          const modalAct = await tryConfirmModal();
          if (modalAct) {
            modalsClicked += 1;
            await page.waitForTimeout(1500);
            if (modalAct.retrySubmit && page.url().includes("/platform/post/create")) {
              return { ok: false, retrySubmit: true, reason: "已完成原创声明弹窗，需重新点击发表" };
            }
            continue;
          }
        }

        const shadowText = await root.innerText().catch(() => "");
        const successToast = action === "publish"
          ? /(发表成功|已发表|定时发表成功)/.exec(shadowText)?.[1]
          : /(已保存草稿|保存草稿成功|草稿已保存|保存成功)/.exec(shadowText)?.[1];
        const submitStillVisible = action === "publish"
          ? await root.locator("button.weui-desktop-btn_primary", { hasText: /^发表$/ }).first().isVisible().catch(() => false)
          : await root.locator("button", { hasText: /^保存草稿$/ }).first().isVisible().catch(() => false);
        if (successToast && !submitStillVisible) {
          return { ok: true, reason: `检测到成功提示「${successToast}」且表单已关闭` };
        }
        await page.waitForTimeout(1000);
      }

      // Failed to verify: prioritize visible form errors & visible dialogs (never hidden leave-guard dialogs).
      const visibleErrors = await collectVisibleFormErrors();
      const snippet = visibleErrors.length > 0
        ? visibleErrors.join("；").slice(0, 260)
        : (await root.innerText().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 260);
      return {
        ok: false,
        reason: `点击「${action === "publish" ? "发表" : "保存草稿"}」20 秒后仍停留在 ${page.url()}，未确认提交成功（页面可见提示：${snippet || "无"}）`,
      };
    };

    const waitForEnabledButton = async (btn: Locator, label: string): Promise<{ ok: true } | { ok: false; reason: string }> => {
      await btn.waitFor({ state: "visible", timeout: 15_000 });
      const enableDeadline = Date.now() + 20_000;
      while (Date.now() < enableDeadline) {
        if (!(await isButtonEffectivelyDisabled(btn))) return { ok: true };
        await page.waitForTimeout(1000);
      }
      const visibleErrors = await collectVisibleFormErrors();
      const detail = visibleErrors.length > 0 ? visibleErrors.join("；") : "按钮保持禁用状态（可能视频转码未完或表单校验未通过）";
      return { ok: false, reason: `「${label}」按钮不可点击：${detail}` };
    };

    // 5. Execute final action: draft (`保存草稿`) OR publish (`发表` — ONLY if safety valve & quality gate passed).
    let finalOutcome = "draft";
    if (gate.effectiveAction === "publish") {
      // Note: WeChat Channels disables 保存草稿 when 定时发表 is selected; only touch 定时 in publish mode (>= 2h ahead).
      if (schedule.valid && schedule.minutesAhead >= 120) {
        const schedRadio = root.getByText(/^定时$/).first();
        if (await waitVisible(schedRadio, 3_000)) {
          await schedRadio.click().catch(() => {});
          await page.waitForTimeout(800);
          const dateInput = root.locator('input[placeholder*="选择发表时间"], input[placeholder*="定时"]').first();
          if (await waitVisible(dateInput, 3_000)) {
            await dateInput.fill(schedule.label).catch(() => {});
          }
        }
      }
      const pubBtn = root.locator("button.weui-desktop-btn_primary", { hasText: /^发表$/ }).first();
      const enabledCheck = await waitForEnabledButton(pubBtn, "发表");
      if (!enabledCheck.ok) {
        if ((await recoverMidFlowAuth("发表前校验")) !== "ok") return;
        const failShot = path.join(artifacts.dir, "publish-result.png");
        await page.screenshot({ path: failShot, fullPage: true }).catch(() => {});
        await writePublishStatus(artifacts.dir, {
          date: artifacts.date,
          updatedAt: beijingIso(Date.now()),
          requestedMode: options.mode,
          effectiveAction: gate.effectiveAction,
          status: "failed",
          detail: enabledCheck.reason,
          qualityGatePassed: gate.passed,
          safetyValveEnabled: gate.safetyValveEnabled,
          gateReasons: gate.reasons,
          shortTitle: artifacts.shortTitle,
          videoPath: artifacts.videoPath,
          cover3x4Path: artifacts.cover3x4Path,
          screenshotPath: failShot,
          profileDir,
        });
        throw new Error(enabledCheck.reason);
      }
      if (!(await clickWithAuthRecovery(pubBtn, "点击发表"))) return;
      console.log("  已点击「发表」，等待弹窗确认与跳转校验…");
      let verify = await handlePostSubmitAndVerify("publish");
      if (!verify.ok && verify.retrySubmit) {
        if (!(await clickWithAuthRecovery(pubBtn, "原创确认后重新发表"))) return;
        verify = await handlePostSubmitAndVerify("publish");
      }
      if (!verify.ok && verify.authBlock) {
        const postAuth = await recoverMidFlowAuth("发表提交");
        if (postAuth !== "ok") return;
        if (!(await clickWithAuthRecovery(pubBtn, "重新点击发表"))) return;
        verify = await handlePostSubmitAndVerify("publish");
      }
      if (!verify.ok) {
        if (verify.authBlock) {
          await recordAuthBlock(verify.authBlock, "视频号发表时触发验证");
          return;
        }
        const failShot = path.join(artifacts.dir, "publish-result.png");
        await page.screenshot({ path: failShot, fullPage: true }).catch(() => {});
        await writePublishStatus(artifacts.dir, {
          date: artifacts.date,
          updatedAt: beijingIso(Date.now()),
          requestedMode: options.mode,
          effectiveAction: gate.effectiveAction,
          status: "failed",
          detail: verify.reason,
          qualityGatePassed: gate.passed,
          safetyValveEnabled: gate.safetyValveEnabled,
          gateReasons: gate.reasons,
          shortTitle: artifacts.shortTitle,
          videoPath: artifacts.videoPath,
          cover3x4Path: artifacts.cover3x4Path,
          screenshotPath: failShot,
          profileDir,
        });
        throw new Error(verify.reason);
      }
      console.log(`  发表已验证：${verify.reason}`);
      finalOutcome = schedule.valid && schedule.minutesAhead >= 120 ? `scheduled (${schedule.label})` : "published";
    } else {
      // Save pre-staging screenshot of filled form right before clicking 保存草稿, then click 保存草稿!
      await page.screenshot({ path: path.join(artifacts.dir, "publish-form.png"), fullPage: true }).catch(() => {});
      const draftBtn = root.locator("button", { hasText: /^保存草稿$/ }).first();
      await draftBtn.waitFor({ state: "visible", timeout: 15_000 });
      if (!(await clickWithAuthRecovery(draftBtn, "保存草稿"))) return;
      console.log("  已点击「保存草稿」，等待保存校验…");
      let verify = await handlePostSubmitAndVerify("draft");
      if (!verify.ok && verify.authBlock) {
        const postAuth = await recoverMidFlowAuth("保存草稿提交");
        if (postAuth !== "ok") return;
        if (!(await clickWithAuthRecovery(draftBtn, "重新点击保存草稿"))) return;
        verify = await handlePostSubmitAndVerify("draft");
      }
      if (!verify.ok) {
        if (verify.authBlock) {
          await recordAuthBlock(verify.authBlock, "视频号保存草稿时触发验证");
          return;
        }
        const failShot = path.join(artifacts.dir, "publish-result.png");
        await page.screenshot({ path: failShot, fullPage: true }).catch(() => {});
        await writePublishStatus(artifacts.dir, {
          date: artifacts.date,
          updatedAt: beijingIso(Date.now()),
          requestedMode: options.mode,
          effectiveAction: gate.effectiveAction,
          status: "failed",
          detail: verify.reason,
          qualityGatePassed: gate.passed,
          safetyValveEnabled: gate.safetyValveEnabled,
          gateReasons: gate.reasons,
          shortTitle: artifacts.shortTitle,
          videoPath: artifacts.videoPath,
          cover3x4Path: artifacts.cover3x4Path,
          screenshotPath: failShot,
          profileDir,
        });
        throw new Error(verify.reason);
      }
      console.log(`  草稿已验证：${verify.reason}`);
      finalOutcome = "draft";
    }

    const resultShot = path.join(artifacts.dir, "publish-result.png");
    await page.screenshot({ path: resultShot, fullPage: true }).catch(() => {});

    const statusKey: PublishStatusRecord["status"] =
      finalOutcome === "draft" ? "draft" : finalOutcome.startsWith("scheduled") ? "scheduled" : "published";
    await writePublishStatus(artifacts.dir, {
      date: artifacts.date,
      updatedAt: beijingIso(Date.now()),
      requestedMode: options.mode,
      effectiveAction: gate.effectiveAction,
      status: statusKey,
      detail: finalOutcome,
      qualityGatePassed: gate.passed,
      safetyValveEnabled: gate.safetyValveEnabled,
      gateReasons: gate.reasons,
      shortTitle: artifacts.shortTitle,
      declaredOriginal,
      originalType: selectedOriginalType,
      videoPath: artifacts.videoPath,
      cover3x4Path: artifacts.cover3x4Path,
      screenshotPath: resultShot,
      profileDir,
    });

    const isReviewDraft = finalOutcome === "draft";
    const noteLines = [
      `状态：${isReviewDraft ? "已存入视频号草稿箱（等待你最终审核发表）" : finalOutcome}`,
      `短标题：${artifacts.shortTitle}`,
      ...(artifacts.metrics.question ? [`问题：${artifacts.metrics.question}`] : []),
      ...(artifacts.metrics.answer ? [`答案：${artifacts.metrics.answer}`] : []),
      ...(artifacts.metrics.takeaway ? [`带走的一句：${artifacts.metrics.takeaway}`] : []),
      `原创声明：${declaredOriginal ? `已勾选（类型：${selectedOriginalType ?? origConfig.originalType}）` : `未勾选（${originalNote}）`}`,
      `时长：${artifacts.metrics.durationSec ?? "?"}s | 质量分：${artifacts.metrics.qualityScore ?? "N/A"}/100 | 风格：${artifacts.metrics.visualStyle ?? "editorial_plate"}`,
      ...(gate.reasons.length ? [`门禁/安全阀提示：${gate.reasons.join("；")}`] : ["质量门禁：全部通过"]),
      `审核清单：${path.join(artifacts.dir, "REVIEW.md")}`,
      ...(isReviewDraft ? ["下一步：打开视频号助手 → 草稿箱 → 核对成片并点「发表」"] : []),
      ...(artifacts.pinnedComment ? ["", "【一键复制置顶评论】", artifacts.pinnedComment] : []),
    ];

    await notifyVideoEvent({
      title: `e/acc ${artifacts.metrics.series ?? "AI 早报"} ${artifacts.date} · ${isReviewDraft ? "草稿已就绪，等你审核发表" : "已发表"}`,
      body: noteLines.join("\n"),
      level: gate.passed ? "success" : "warn",
      imagePath: artifacts.cover3x4Path ?? resultShot,
    });
    console.log(`✅ 视频号助手操作完成：${finalOutcome}（截图：${resultShot}）`);
  } catch (err) {
    const curPage = context.pages()[0];
    if (curPage) {
      const lateAuth = await detectAuthOrCaptchaBlock(curPage).catch(() => null);
      if (lateAuth) {
        const shot = path.join(artifacts.dir, "auth-expired.png");
        await curPage.screenshot({ path: shot, fullPage: false }).catch(() => {});
        await writePublishStatus(artifacts.dir, {
          date: artifacts.date,
          updatedAt: beijingIso(Date.now()),
          requestedMode: options.mode,
          effectiveAction: gate.effectiveAction,
          status: "auth_required",
          detail: lateAuth,
          qualityGatePassed: gate.passed,
          safetyValveEnabled: gate.safetyValveEnabled,
          gateReasons: gate.reasons,
          shortTitle: artifacts.shortTitle,
          videoPath: artifacts.videoPath,
          cover3x4Path: artifacts.cover3x4Path,
          screenshotPath: shot,
          profileDir,
        });
        console.error(`wechat-video-publish: ${lateAuth}（诊断截图：${shot}）`);
        process.exitCode = EXIT_AUTH_REQUIRED;
        return;
      }
      await curPage.screenshot({ path: path.join(artifacts.dir, "publish-error.png"), fullPage: true }).catch(() => {});
    }
    throw err;
  } finally {
    await context.close();
  }
}

async function main(): Promise<void> {
  if (hasFlag("--login-live")) {
    await runTelegramLiveLoginOnly();
    return;
  }
  if (hasFlag("--login")) {
    await runInteractiveLogin();
    return;
  }
  const outRoot = expand(arg("--out-root") ?? path.join(homedir(), "Movies", "e-acc-daily"));
  const dirPath = arg("--dir") ?? (hasFlag("--today") ? path.join(outRoot, beijingDate(Date.now())) : undefined);
  if (!dirPath) {
    console.error("Usage: scripts/wechat-video-publish.ts --login | --login-live | (--dir <outDir> | --today) [--mode draft|publish|dry-run] [--schedule-time 07:30] [--headed] [--wait-login] [--telegram-live-login] [--human-approved]");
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
    waitLogin: hasFlag("--wait-login"),
    telegramLiveLogin: hasFlag("--telegram-live-login"),
    humanApproved: hasFlag("--human-approved"),
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(`wechat-video-publish: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
