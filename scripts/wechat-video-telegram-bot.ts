// Telegram mobile review & 1-tap remote publish daemon for unattended Mac mini 视频号 「AI 早报」.
//
// Security & Platform Rules (strictly enforced):
//   1. Single-owner allowlist: ONLY processes updates where `String(chat.id) === String(TELEGRAM_CHAT_ID)`.
//      All other chats are silently ignored; `TELEGRAM_BOT_TOKEN` is never echoed in logs or messages.
//   2. Explicit human-in-the-loop publish: tapping `✅ 立即发表` or `⏰ 定时 07:30` sets
//      `WECHAT_VIDEO_AUTOPUBLISH_ENABLED=true` ONLY for that confirmed child invocation of
//      `scripts/wechat-video-publish.ts` (protected by a per-date mutex against double-taps).
//   3. Zero-bypass auth handling: exit code 20 forwards `auth-expired.png` + login instructions.
//
// Usage:
//   node --env-file-if-exists=.env scripts/wechat-video-telegram-bot.ts --send-review ~/Movies/e-acc-daily/2026-12-09
//   node --env-file-if-exists=.env scripts/wechat-video-telegram-bot.ts [--daemon] [--out-root ~/Movies/e-acc-daily]
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beijingDate, beijingTime } from "@aihot/contracts/time";

interface VideoRenderMetrics {
  date?: string;
  visualStyle?: string;
  durationSec?: number;
  coverHookHeadline?: string;
  qualityScore?: number | null;
  alignmentCoverage?: number;
  qaWarnings?: string[];
  loudness?: { outputI?: number; outputTp?: number };
  pacing?: { hookSec: number; note: string };
  formats?: string[];
  landscapeVideo?: string | null;
  cadence?: { speechTempo?: number; silenceTrimmedSec?: number };
  visualQa?: { ok: boolean; frameCount: number; blankFrames: number; contactSheet?: string } | null;
  factCheck?: { needsReview: number; checkTime: number; verified: number } | null;
}

interface PublishStatusRecord {
  date: string;
  updatedAt: string;
  status: "dry-run" | "draft" | "published" | "scheduled" | "auth_required" | "failed";
  detail: string;
  screenshotPath: string | null;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const DEFAULT_OUT_ROOT = path.join(homedir(), "Movies", "e-acc-daily");
const OFFSET_FILE = path.join(homedir(), ".local", "share", "e-acc-video", "tg-bot-offset.json");
const HERMES_SESSION_FILE = path.join(homedir(), ".local", "share", "e-acc-video", "tg-hermes-session.json");
const EXIT_AUTH_REQUIRED = 20;
const TELEGRAM_MAX_DIRECT_VIDEO_BYTES = 10 * 1024 * 1024; // Auto-transcode >10 MB masters to fast ~3-4 MB 720p mobile previews for reliable upload
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const expand = (p: string) => path.resolve(p.replace(/^~(?=\/|$)/, homedir()));

// ── Telegram Bot API Types ────────────────────────────────────────────────────

interface TgInlineButton {
  text: string;
  callback_data: string;
}

interface TgInlineKeyboardMarkup {
  inline_keyboard: TgInlineButton[][];
}

interface TgChat {
  id: number | string;
}

interface TgPhotoSize {
  file_id: string;
  file_size?: number;
  width?: number;
  height?: number;
}

interface TgMessage {
  message_id: number;
  chat: TgChat;
  text?: string;
  caption?: string;
  photo?: TgPhotoSize[];
  reply_to_message?: {
    message_id?: number;
    text?: string;
    caption?: string;
  };
}

interface TgCallbackQuery {
  id: string;
  data?: string;
  message?: TgMessage;
}

interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  callback_query?: TgCallbackQuery;
}

interface TgApiResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
}

export interface TelegramConfig {
  token: string;
  chatId: string;
}

export interface ReviewPackageResult {
  date: string;
  dir: string;
  videoSent: boolean;
  transcodedPreview: boolean;
  reviewMessageId: number | null;
}

// ── Secret Redaction & Env Helpers ────────────────────────────────────────────

function requireTelegramConfig(): TelegramConfig {
  const token = (process.env.TELEGRAM_BOT_TOKEN ?? "").trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID ?? "").trim();
  if (!token || !chatId) {
    throw new Error("TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID must both be configured");
  }
  return { token, chatId };
}

export function redactSecrets(text: string): string {
  let out = text.replace(/bot\d+:[A-Za-z0-9_-]{20,}/g, "bot<REDACTED>");
  const secretValues = [
    process.env.TELEGRAM_BOT_TOKEN,
    process.env.ELEVENLABS_API_KEY,
    process.env.LLM_API_KEY,
    process.env.WECHAT_VIDEO_TOKEN,
    process.env.WECHAT_NOTIFY_WEBHOOK,
    process.env.VOLCENGINE_ARK_API_KEY,
    process.env.VOLCENGINE_TTS_API_KEY,
    process.env.MINIMAX_API_KEY,
    process.env.SOCIALDATA_API_KEY,
    process.env.XJJK_DEEPSEEK_KEY,
    process.env.DATABASE_URL,
    process.env.OPENAI_API_KEY,
    process.env.ANTHROPIC_API_KEY,
    process.env.GOOGLE_API_KEY,
    process.env.GEMINI_API_KEY,
  ]
    .map((v) => v?.trim() ?? "")
    .filter((v) => v.length >= 8);
  for (const secret of secretValues) {
    out = out.split(secret).join("<REDACTED>");
  }
  return out;
}

async function fileSize(p: string): Promise<number> {
  return stat(p).then((s) => (s.isFile() ? s.size : 0)).catch(() => 0);
}

async function readOptText(p: string): Promise<string> {
  return readFile(p, "utf8").catch(() => "");
}

async function readOptJson<T>(p: string): Promise<T | null> {
  const raw = await readOptText(p);
  if (!raw.trim()) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

// ── Zero-Dependency Telegram Bot API Client (Native fetch + FormData) ─────────

async function tgJson<T>(
  cfg: TelegramConfig,
  method: string,
  payload: Record<string, unknown>,
  opts: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<T> {
  const timeoutSignal = AbortSignal.timeout(opts.timeoutMs ?? 25_000);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;
  const res = await fetch(`https://api.telegram.org/bot${cfg.token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });
  const text = await res.text();
  let parsed: TgApiResponse<T>;
  try {
    parsed = JSON.parse(text) as TgApiResponse<T>;
  } catch {
    throw new Error(`Telegram ${method} HTTP ${res.status}: ${redactSecrets(text.slice(0, 240))}`);
  }
  if (!res.ok || !parsed.ok) {
    throw new Error(`Telegram ${method} HTTP ${res.status}: ${redactSecrets(parsed.description ?? text.slice(0, 240))}`);
  }
  return parsed.result as T;
}

async function tgMultipart<T>(
  cfg: TelegramConfig,
  method: string,
  form: FormData,
  timeoutMs = 180_000,
): Promise<T> {
  const res = await fetch(`https://api.telegram.org/bot${cfg.token}/${method}`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let parsed: TgApiResponse<T>;
  try {
    parsed = JSON.parse(text) as TgApiResponse<T>;
  } catch {
    throw new Error(`Telegram ${method} HTTP ${res.status}: ${redactSecrets(text.slice(0, 240))}`);
  }
  if (!res.ok || !parsed.ok) {
    throw new Error(`Telegram ${method} HTTP ${res.status}: ${redactSecrets(parsed.description ?? text.slice(0, 240))}`);
  }
  return parsed.result as T;
}

async function tgSendMessage(
  cfg: TelegramConfig,
  text: string,
  replyMarkup?: TgInlineKeyboardMarkup,
): Promise<TgMessage> {
  const chunks: string[] = [];
  const clean = redactSecrets(text).trim() || "（空）";
  for (let i = 0; i < clean.length; i += 3900) {
    chunks.push(clean.slice(i, i + 3900));
  }
  let last!: TgMessage;
  for (let i = 0; i < chunks.length; i += 1) {
    const isLast = i === chunks.length - 1;
    last = await tgJson<TgMessage>(cfg, "sendMessage", {
      chat_id: cfg.chatId,
      text: chunks[i],
      disable_web_page_preview: true,
      ...(isLast && replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
  }
  return last;
}

async function tgSendPhoto(
  cfg: TelegramConfig,
  photoPath: string,
  caption: string,
  replyMarkup?: TgInlineKeyboardMarkup,
): Promise<TgMessage> {
  const bytes = await readFile(photoPath);
  const ext = path.extname(photoPath).toLowerCase();
  const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
  const form = new FormData();
  form.append("chat_id", cfg.chatId);
  form.append("photo", new Blob([bytes], { type: mime }), path.basename(photoPath));
  form.append("caption", redactSecrets(caption).slice(0, 1000));
  if (replyMarkup) form.append("reply_markup", JSON.stringify(replyMarkup));
  return tgMultipart<TgMessage>(cfg, "sendPhoto", form, 60_000);
}

async function tgSendVideo(
  cfg: TelegramConfig,
  videoPath: string,
  opts: { caption?: string; width?: number; height?: number; durationSec?: number; thumbnailPath?: string | null } = {},
): Promise<TgMessage> {
  const bytes = await readFile(videoPath);
  const form = new FormData();
  form.append("chat_id", cfg.chatId);
  form.append("video", new Blob([bytes], { type: "video/mp4" }), path.basename(videoPath));
  form.append("supports_streaming", "true");
  if (opts.width) form.append("width", String(opts.width));
  if (opts.height) form.append("height", String(opts.height));
  if (opts.durationSec) form.append("duration", String(Math.round(opts.durationSec)));
  if (opts.caption) form.append("caption", redactSecrets(opts.caption).slice(0, 1000));
  if (opts.thumbnailPath && (await fileSize(opts.thumbnailPath)) > 512) {
    const thumbBytes = await readFile(opts.thumbnailPath);
    form.append("thumbnail", new Blob([thumbBytes], { type: "image/jpeg" }), "thumb.jpg");
  }
  return tgMultipart<TgMessage>(cfg, "sendVideo", form, 240_000);
}

async function tgAnswerCallback(cfg: TelegramConfig, callbackQueryId: string, text?: string): Promise<void> {
  await tgJson(cfg, "answerCallbackQuery", {
    callback_query_id: callbackQueryId,
    ...(text ? { text: redactSecrets(text).slice(0, 180) } : {}),
  }).catch(() => {});
}

async function tgUpdateCard(
  cfg: TelegramConfig,
  msg: TgMessage | undefined,
  newText: string,
  replyMarkup?: TgInlineKeyboardMarkup,
): Promise<void> {
  if (!msg) return;
  const safe = redactSecrets(newText);
  const isPhoto = Boolean(msg.photo?.length);
  const method = isPhoto ? "editMessageCaption" : "editMessageText";
  const body: Record<string, unknown> = {
    chat_id: cfg.chatId,
    message_id: msg.message_id,
    ...(isPhoto ? { caption: safe.slice(0, 1000) } : { text: safe.slice(0, 3900), disable_web_page_preview: true }),
    ...(replyMarkup ? { reply_markup: replyMarkup } : { reply_markup: { inline_keyboard: [] } }),
  };
  await tgJson(cfg, method, body).catch(() => {});
}

async function tgSendChatAction(cfg: TelegramConfig, action: "typing" | "upload_photo" | "upload_video" = "typing"): Promise<void> {
  await tgJson(cfg, "sendChatAction", { chat_id: cfg.chatId, action }, { timeoutMs: 8_000 }).catch(() => {});
}

async function tgDeleteMessage(cfg: TelegramConfig, messageId: number): Promise<void> {
  await tgJson(cfg, "deleteMessage", { chat_id: cfg.chatId, message_id: messageId }, { timeoutMs: 8_000 }).catch(() => {});
}

async function tgEditMessageText(cfg: TelegramConfig, messageId: number, text: string): Promise<void> {
  await tgJson(
    cfg,
    "editMessageText",
    {
      chat_id: cfg.chatId,
      message_id: messageId,
      text: redactSecrets(text).slice(0, 3900),
      disable_web_page_preview: true,
    },
    { timeoutMs: 10_000 },
  ).catch(() => {});
}

async function tgDownloadPhoto(cfg: TelegramConfig, photos: TgPhotoSize[]): Promise<string | null> {
  if (!photos.length) return null;
  const best = photos[photos.length - 1]!;
  if (!best.file_id) return null;
  const fileInfo = await tgJson<{ file_path?: string }>(cfg, "getFile", { file_id: best.file_id }, { timeoutMs: 15_000 });
  const filePath = (fileInfo.file_path ?? "").trim();
  if (!filePath) return null;
  const res = await fetch(`https://api.telegram.org/file/bot${cfg.token}/${filePath}`, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    throw new Error(`Telegram photo download HTTP ${res.status}`);
  }
  const rawExt = path.extname(filePath).toLowerCase();
  const ext = [".jpg", ".jpeg", ".png", ".webp"].includes(rawExt) ? rawExt : ".jpg";
  const dst = path.join(tmpdir(), `eacc-tg-img-${Date.now()}-${randomBytes(4).toString("hex")}${ext}`);
  await writeFile(dst, Buffer.from(await res.arrayBuffer()));
  return dst;
}

async function tgSetMyCommands(cfg: TelegramConfig): Promise<void> {
  await tgJson(
    cfg,
    "setMyCommands",
    {
      commands: [
        { command: "status", description: "查看今日成片、状态与 Hermes 会话" },
        { command: "latest", description: "推送最新一期成片与一键发表面板" },
        { command: "pack", description: "发送多平台文案包" },
        { command: "analytics", description: "视频号数据采集与 AI 复盘" },
        { command: "login", description: "获取视频号实时扫码二维码" },
        { command: "run", description: "远程触发今日 AI 早报生成" },
        { command: "model", description: "查看或切换 Hermes 模型" },
        { command: "reasoning", description: "查看或调整 Hermes 推理深度" },
        { command: "usage", description: "查看 Hermes Token 与额度用量" },
        { command: "skills", description: "管理 Hermes Skills" },
        { command: "new", description: "开启新的 Hermes Agent 对话" },
        { command: "stop", description: "中止正在运行的 Hermes 任务" },
        { command: "help", description: "查看全部功能说明" },
      ],
    },
    { timeoutMs: 10_000 },
  ).catch(() => {});
}

// ── Hermes Agent Bridge (Full Native Agent Capabilities via `hermes chat`) ───

export interface HermesBridgeConfig {
  enabled: boolean;
  bin: string;
  workdir: string;
  runBudgetSec: number;
  maxTurns: number | null;
  model: string | null;
  preloadSkills: string[];
}

export interface HermesStreamResult {
  sessionId: string | null;
  text: string;
  exitCode: number | null;
  toolsUsed: string[];
  durationMs: number | null;
  error: string | null;
}

export type TelegramRoute =
  | { kind: "builtin"; cmd: string; argDate?: string }
  | { kind: "hermes"; prompt: string; hasPhoto: boolean }
  | { kind: "ignore" };

const BUILTIN_COMMANDS = new Set([
  "/help",
  "/start",
  "/status",
  "/latest",
  "/pack",
  "/analytics",
  "/login",
  "/run",
  "/new",
  "/reset",
  "/stop",
]);

export function resolveHermesBridgeConfig(env: NodeJS.ProcessEnv = process.env): HermesBridgeConfig {
  const rawEnabled = (env.HERMES_BRIDGE_ENABLED ?? "true").trim().toLowerCase();
  const enabled = rawEnabled !== "false" && rawEnabled !== "0" && rawEnabled !== "off";
  const bin = (env.HERMES_BIN ?? "hermes").trim() || "hermes";
  const workdir = expand((env.HERMES_WORKDIR ?? REPO_ROOT).trim() || REPO_ROOT);
  const budgetRaw = Number(env.HERMES_RUN_BUDGET_SEC ?? 300);
  const runBudgetSec = Math.min(1800, Math.max(30, Number.isFinite(budgetRaw) ? Math.round(budgetRaw) : 300));
  const maxTurnsRaw = env.HERMES_MAX_TURNS ? Number(env.HERMES_MAX_TURNS) : NaN;
  const maxTurns = Number.isFinite(maxTurnsRaw) && maxTurnsRaw > 0 ? Math.round(maxTurnsRaw) : null;
  const model = (env.HERMES_MODEL ?? "").trim() || null;
  const preloadSkills = (env.HERMES_PRELOAD_SKILLS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return { enabled, bin, workdir, runBudgetSec, maxTurns, model, preloadSkills };
}

export function buildHermesChatArgs(
  cfg: HermesBridgeConfig,
  opts: { sessionId?: string | null } = {},
): string[] {
  // Keep strictly to flags accepted by both standalone Hermes CLI and Hermes Gateway RPC
  // (Gateway rejects --run-budget, --source telegram, and --image; timeout is enforced by Node
  // killTimer and photos are passed via local file path for Hermes's native vision_analyze tool).
  const args = [
    "chat",
    "--query-file", "-",
    "--oneshot",
    "--format", "stream-json",
    "--in", cfg.workdir,
    "--yolo",
    "--accept-hooks",
  ];
  if (opts.sessionId) args.push("--resume", opts.sessionId);
  if (cfg.model) args.push("--model", cfg.model);
  if (cfg.maxTurns) args.push("--max-turns", String(cfg.maxTurns));
  for (const skill of cfg.preloadSkills) args.push("--skills", skill);
  return args;
}

export function formatHermesPromptWithImage(prompt: string, imagePath: string | null): string {
  if (!imagePath) return prompt;
  return `[用户发送了一张图片，已保存到本地路径：${imagePath}，请使用视觉工具查看图片内容后再回答]\n\n${prompt}`;
}

export function parseHermesStreamOutput(rawStdout: string): HermesStreamResult {
  let sessionId: string | null = null;
  let resultText = "";
  const textChunks: string[] = [];
  let exitCode: number | null = null;
  const toolsUsed: string[] = [];
  let durationMs: number | null = null;
  let error: string | null = null;

  for (const rawLine of rawStdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (!line.startsWith("{")) {
      const m = /^(?:Session|session_id):\s*(\S+)$/.exec(line);
      if (m?.[1]) sessionId = m[1];
      continue;
    }

    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    const evSession = typeof ev.session_id === "string" && ev.session_id.trim() ? ev.session_id.trim() : null;
    if (evSession) sessionId = evSession;

    if (ev.type === "tool_use" && typeof ev.name === "string" && ev.name.trim()) {
      toolsUsed.push(ev.name.trim());
    } else if (ev.type === "text" && typeof ev.text === "string") {
      textChunks.push(ev.text);
    } else if (ev.type === "result") {
      if (typeof ev.text === "string" && ev.text.trim()) resultText = ev.text.trim();
      if (typeof ev.exit_code === "number" && Number.isFinite(ev.exit_code)) exitCode = ev.exit_code;
      if (typeof ev.duration_ms === "number" && Number.isFinite(ev.duration_ms)) durationMs = ev.duration_ms;
      if (typeof ev.error === "string" && ev.error.trim()) error = ev.error.trim();
    } else if (ev.type === "error") {
      const msg = typeof ev.message === "string" ? ev.message : typeof ev.error === "string" ? ev.error : "";
      if (msg.trim()) error = msg.trim();
    }
  }

  const text = resultText || textChunks.join("").trim();
  return { sessionId, text, exitCode, toolsUsed, durationMs, error };
}

export function isStaleHermesSessionError(stderr: string, parsed: HermesStreamResult): boolean {
  const combined = `${stderr}\n${parsed.error ?? ""}`;
  return /session.*not\s+found|no\s+such\s+session|cannot\s+resume|invalid\s+session|unknown\s+session/i.test(combined);
}

export function classifyTelegramMessage(
  msg: Pick<TgMessage, "text" | "caption" | "photo" | "reply_to_message">,
): TelegramRoute {
  const hasPhoto = Boolean(msg.photo?.length);
  const rawBody = (msg.text ?? msg.caption ?? "").trim();

  const attachReplyContext = (prompt: string): string => {
    const quoted = (msg.reply_to_message?.text ?? msg.reply_to_message?.caption ?? "").trim();
    if (!quoted) return prompt;
    const snippet = quoted.length > 600 ? `${quoted.slice(0, 600)}…` : quoted;
    return `[引用上一条消息]\n${snippet}\n\n[用户指令]\n${prompt}`;
  };

  if (rawBody.startsWith("/")) {
    const parts = rawBody.split(/\s+/);
    const cmd = parts[0]!.split("@")[0]!.toLowerCase();
    if (BUILTIN_COMMANDS.has(cmd)) {
      const argDate = parts[1] && DATE_RE.test(parts[1]) ? parts[1] : undefined;
      return { kind: "builtin", cmd, argDate };
    }
    if (cmd === "/agent" || cmd === "/hermes") {
      const rest = rawBody.slice(parts[0]!.length).trim();
      const prompt = rest || (hasPhoto ? "请分析这张图片并说明重点。" : "");
      if (!prompt) return { kind: "builtin", cmd: "/help" };
      // Pass through `/agent /status` or `/agent /help` verbatim so Hermes built-ins remain reachable.
      return { kind: "hermes", prompt: rest.startsWith("/") ? rest : attachReplyContext(prompt), hasPhoto };
    }
    // Forward all other slash commands (e.g. /model, /reasoning, /usage, /skills, /memory, /<skill>)
    // directly to Hermes Agent after stripping any Telegram @botname mention suffix.
    const normalizedSlash = rawBody.replace(/^(\/[A-Za-z0-9_-]+)@[A-Za-z0-9_]+/, "$1");
    return { kind: "hermes", prompt: hasPhoto ? attachReplyContext(normalizedSlash) : normalizedSlash, hasPhoto };
  }

  if (!rawBody && !hasPhoto) return { kind: "ignore" };
  const prompt = rawBody || "请分析这张图片并说明重点。";
  return { kind: "hermes", prompt: attachReplyContext(prompt), hasPhoto };
}

function buildHermesChildEnv(): NodeJS.ProcessEnv {
  const currentPath = process.env.PATH ?? "/usr/bin:/bin";
  const extraDirs = [path.join(homedir(), ".local", "bin"), "/opt/homebrew/bin", "/opt/homebrew/opt/node@24/bin"];
  const parts = currentPath.split(":").filter(Boolean);
  for (const dir of [...extraDirs].reverse()) {
    if (!parts.includes(dir)) parts.unshift(dir);
  }
  return {
    ...process.env,
    HOME: process.env.HOME || homedir(),
    PATH: parts.join(":"),
  };
}

async function loadHermesSessionId(): Promise<string | null> {
  const data = await readOptJson<{ sessionId?: string | null }>(HERMES_SESSION_FILE);
  return typeof data?.sessionId === "string" && data.sessionId.trim() ? data.sessionId.trim() : null;
}

async function saveHermesSessionId(sessionId: string | null): Promise<void> {
  await mkdir(path.dirname(HERMES_SESSION_FILE), { recursive: true });
  await writeFile(
    HERMES_SESSION_FILE,
    JSON.stringify({ sessionId, updatedAt: `${beijingDate(Date.now())} ${beijingTime(Date.now())}` }) + "\n",
    "utf8",
  );
}

// ── Media / Subprocess Helpers ────────────────────────────────────────────────

function runProcess(
  command: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; maxTailChars?: number } = {},
): Promise<{ code: number; tail: string }> {
  return new Promise((resolve, reject) => {
    const maxTail = opts.maxTailChars ?? 2800;
    let tail = "";
    const push = (buf: Buffer) => {
      tail += buf.toString("utf8");
      if (tail.length > maxTail * 2) tail = tail.slice(-maxTail);
    };
    const child = spawn(command, args, {
      cwd: opts.cwd ?? REPO_ROOT,
      env: opts.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", push);
    child.stderr.on("data", push);
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, tail: tail.slice(-maxTail).trim() }));
  });
}

async function transcodeTelegramPreview(srcMp4: string, dstMp4: string): Promise<void> {
  const args = [
    "-y",
    "-hide_banner",
    "-loglevel", "error",
    "-i", srcMp4,
    "-vf", "scale=720:-2",
    "-c:v", "libx264",
    "-preset", "fast",
    "-crf", "26",
    "-pix_fmt", "yuv420p",
    "-movflags", "+faststart",
    "-c:a", "aac",
    "-b:a", "128k",
    dstMp4,
  ];
  const res = await runProcess("ffmpeg", args);
  if (res.code !== 0) {
    throw new Error(`ffmpeg preview transcode exited ${res.code}: ${res.tail}`);
  }
}

async function findMp4InDir(dir: string): Promise<string | null> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const primary = names.find((f) => /^AI早报-\d{4}-\d{2}-\d{2}\.mp4$/.test(f)) ?? names.find((f) => f.endsWith(".mp4") && !f.startsWith("_"));
  if (!primary) return null;
  const full = path.join(dir, primary);
  return (await fileSize(full)) > 50_000 ? full : null;
}

async function loadDirSummary(dirPath: string) {
  const dir = expand(dirPath);
  const [mp4Path, metrics, publishStatus, caption, pinnedComment, checkText] = await Promise.all([
    findMp4InDir(dir),
    readOptJson<VideoRenderMetrics>(path.join(dir, "metrics.json")),
    readOptJson<PublishStatusRecord>(path.join(dir, "publish-status.json")),
    readOptText(path.join(dir, "caption.txt")),
    readOptText(path.join(dir, "pinned-comment.txt")),
    readOptText(path.join(dir, "check.txt")),
  ]);
  const mp4Bytes = mp4Path ? await fileSize(mp4Path) : 0;
  const cover3x4 = path.join(dir, "cover-3x4.png");
  const cover3x4Path = (await fileSize(cover3x4)) > 512 ? cover3x4 : null;
  const qaSheet = path.join(dir, "qa-contact-sheet.jpg");
  const qaContactSheetPath = (await fileSize(qaSheet)) > 1024 ? qaSheet : null;
  const dateFromMp4 = mp4Path ? path.basename(mp4Path).match(/(\d{4}-\d{2}-\d{2})/)?.[1] : undefined;
  const dateFromDir = DATE_RE.test(path.basename(dir)) ? path.basename(dir) : undefined;
  const date = metrics?.date ?? dateFromMp4 ?? dateFromDir ?? beijingDate(Date.now());
  const landscapeName = metrics?.landscapeVideo ?? `AI早报-${date}-16x9.mp4`;
  const hasLandscape = (await fileSize(path.join(dir, landscapeName))) > 50_000;
  const factCheckFile = await readOptJson<{ needsReviewCount?: number; checkTimeCount?: number; verifiedCount?: number }>(
    path.join(dir, "fact-check.json"),
  );
  const factCheck = metrics?.factCheck ?? (factCheckFile
    ? {
        needsReview: factCheckFile.needsReviewCount ?? 0,
        checkTime: factCheckFile.checkTimeCount ?? 0,
        verified: factCheckFile.verifiedCount ?? 0,
      }
    : null);
  const title = (metrics?.coverHookHeadline ?? caption.split("\n")[0] ?? `AI早报 ${date}`).trim();
  return {
    dir,
    date,
    title,
    mp4Path,
    mp4Bytes,
    cover3x4Path,
    qaContactSheetPath,
    hasLandscape,
    factCheck,
    metrics,
    publishStatus,
    caption: caption.trim(),
    pinnedComment: pinnedComment.trim(),
    checkText: checkText.trim(),
  };
}

function buildReviewKeyboard(date: string): TgInlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        { text: "✅ 立即发表", callback_data: `pub:now:${date}` },
        { text: "⏰ 定时 07:30", callback_data: `pub:sched:${date}:0730` },
      ],
      [
        { text: "🔍 事实核验", callback_data: `fact:${date}` },
        { text: "📦 多平台文案", callback_data: `pack:${date}` },
      ],
      [
        { text: "📋 置顶评论", callback_data: `pin:${date}` },
        { text: "📊 数据复盘", callback_data: "analytics:run" },
      ],
      [{ text: "🗑️ 仅留草稿", callback_data: `keep:${date}` }],
    ],
  };
}

function formatStatusLabel(status: PublishStatusRecord | null): string {
  if (!status) return "未上传（待审核）";
  switch (status.status) {
    case "draft":
      return "已存草稿箱（待发表）";
    case "published":
      return "已发表";
    case "scheduled":
      return `已设定时（${status.detail}）`;
    case "auth_required":
      return "登录态已过期（需在 mini 扫码）";
    default:
      return status.status;
  }
}

function buildReviewCaption(info: Awaited<ReturnType<typeof loadDirSummary>>): string {
  const dur = typeof info.metrics?.durationSec === "number" ? `${info.metrics.durationSec.toFixed(1)}s` : "未知";
  const score = typeof info.metrics?.qualityScore === "number" ? `${info.metrics.qualityScore}/100` : "—";
  const check = info.checkText ? info.checkText.split("\n")[0]!.slice(0, 60) : "未检";
  const audio = info.metrics?.loudness;
  const lufs = typeof audio?.outputI === "number" && typeof audio.outputTp === "number"
    ? `${audio.outputI.toFixed(1)} LUFS / ${audio.outputTp.toFixed(1)} dBTP`
    : "未实测";
  const pacing = info.metrics?.pacing;
  const sizeMb = info.mp4Bytes > 0 ? `${(info.mp4Bytes / 1024 / 1024).toFixed(1)} MB` : "—";
  const formats = info.hasLandscape ? "9:16 + 16:9" : "9:16";
  const vqa = info.metrics?.visualQa;
  const qaBadge = vqa
    ? (vqa.blankFrames === 0 && vqa.ok ? `🖼️ ${vqa.frameCount}/${vqa.frameCount} 帧正常` : `⚠️ ${vqa.frameCount - vqa.blankFrames}/${vqa.frameCount} 帧正常`)
    : "🖼️ 画面未检";
  const fc = info.factCheck;
  const factLine = fc ? `🔴 ${fc.needsReview} 待核验 · 🟡 ${fc.checkTime} 时效词 · 🟢 ${fc.verified} 已对齐` : "事实核验：未生成";

  return [
    `🎬 AI 早报 · ${info.date}`,
    `📌 ${info.title}`,
    `⏱️ 时长：${dur} (${sizeMb}) ｜ ${formats} ｜ 分镜分：${score}`,
    ...(pacing ? [`开场 ${pacing.hookSec.toFixed(1)} 秒 ${pacing.note}`.trim()] : []),
    `🔊 响度：${lufs} ｜ ${qaBadge}`,
    `🧪 质检：${check}`,
    `🔍 ${factLine}`,
    `📮 状态：${formatStatusLabel(info.publishStatus)}`,
    "",
    "审片确认后点击下方按钮远程触发 mini 发表：",
  ].join("\n");
}

// ── Exported Review Package Sender (`--send-review <dir>`) ────────────────────

export async function sendTelegramReviewPackage(outDir: string): Promise<ReviewPackageResult> {
  const cfg = requireTelegramConfig();
  const info = await loadDirSummary(outDir);
  if (!info.mp4Path) {
    throw new Error(`未找到成片 MP4：${info.dir}`);
  }

  let videoSent = false;
  let transcodedPreview = false;
  const previewPath = path.join(info.dir, "_tg-preview.mp4");
  const thumbPath = path.join(info.dir, "_tg-thumb.jpg");

  try {
    let sendPath = info.mp4Path;
    let width = 1080;
    let height = 1920;

    if (info.mp4Bytes > TELEGRAM_MAX_DIRECT_VIDEO_BYTES) {
      console.error(`[tg-bot] MP4 is ${(info.mp4Bytes / 1024 / 1024).toFixed(1)} MB (>10 MB); transcoding 720p mobile preview...`);
      await transcodeTelegramPreview(info.mp4Path, previewPath);
      sendPath = previewPath;
      width = 720;
      height = 1280;
      transcodedPreview = true;
    }

    // Optional compact JPEG thumbnail (<200 KB) for Telegram video player
    let thumbForVideo: string | null = null;
    if (info.cover3x4Path) {
      const thumbRes = await runProcess("ffmpeg", [
        "-y", "-hide_banner", "-loglevel", "error",
        "-i", info.cover3x4Path,
        "-vf", "scale=320:-2",
        "-q:v", "6",
        thumbPath,
      ]).catch(() => ({ code: 1, tail: "" }));
      if (thumbRes.code === 0 && (await fileSize(thumbPath)) > 512) {
        thumbForVideo = thumbPath;
      }
    }

    await tgSendVideo(cfg, sendPath, {
      caption: `▶️ ${info.date}｜${info.title}${transcodedPreview ? "（720p 手机预览版，发表时使用 1080p 原片）" : ""}`,
      width,
      height,
      durationSec: info.metrics?.durationSec,
      thumbnailPath: thumbForVideo,
    });
    videoSent = true;
  } finally {
    await rm(previewPath, { force: true }).catch(() => {});
    await rm(thumbPath, { force: true }).catch(() => {});
  }

  // Visual QA per-beat contact sheet so the owner can scan all key frames (9:16 + 16:9) before approving.
  if (info.qaContactSheetPath) {
    const vqa = info.metrics?.visualQa;
    await tgSendPhoto(
      cfg,
      info.qaContactSheetPath,
      `🖼️ ${info.date} 画面质检${vqa ? `：${vqa.frameCount - vqa.blankFrames}/${vqa.frameCount} 帧正常` : ""}${info.hasLandscape ? "（9:16 + 16:9）" : ""}`,
    ).catch((err) => console.error(`[tg-bot] QA contact sheet send failed: ${redactSecrets(err instanceof Error ? err.message : String(err))}`));
  }

  const cardCaption = buildReviewCaption(info);
  const keyboard = buildReviewKeyboard(info.date);
  const reviewMsg = info.cover3x4Path
    ? await tgSendPhoto(cfg, info.cover3x4Path, cardCaption, keyboard)
    : await tgSendMessage(cfg, cardCaption, keyboard);

  return {
    date: info.date,
    dir: info.dir,
    videoSent,
    transcodedPreview,
    reviewMessageId: reviewMsg.message_id,
  };
}

// ── Persistent Long-Polling Daemon ────────────────────────────────────────────

async function loadOffset(): Promise<number> {
  const data = await readOptJson<{ offset?: number }>(OFFSET_FILE);
  return typeof data?.offset === "number" && Number.isFinite(data.offset) ? data.offset : 0;
}

async function saveOffset(offset: number): Promise<void> {
  await mkdir(path.dirname(OFFSET_FILE), { recursive: true });
  await writeFile(OFFSET_FILE, JSON.stringify({ offset, updatedAt: `${beijingDate(Date.now())} ${beijingTime(Date.now())}` }) + "\n", "utf8");
}

async function findLatestRenderDir(outRoot: string, requestedDate?: string): Promise<string | null> {
  if (requestedDate && DATE_RE.test(requestedDate)) {
    const candidate = path.join(outRoot, requestedDate);
    if (await findMp4InDir(candidate)) return candidate;
    return null;
  }
  const today = beijingDate(Date.now());
  const todayDir = path.join(outRoot, today);
  if (await findMp4InDir(todayDir)) return todayDir;

  const entries = await readdir(outRoot, { withFileTypes: true }).catch(() => []);
  const dateDirs = entries
    .filter((e) => e.isDirectory() && DATE_RE.test(e.name))
    .map((e) => e.name)
    .sort()
    .reverse();
  for (const d of dateDirs) {
    const full = path.join(outRoot, d);
    if (await findMp4InDir(full)) return full;
  }
  return null;
}

function diskSummary(targetPath: string): string {
  try {
    const out = execFileSync("df", ["-h", targetPath], { encoding: "utf8" });
    const lines = out.trim().split("\n");
    const row = lines[1]?.trim().split(/\s+/);
    if (row && row.length >= 5) return `可用 ${row[3]} / 共 ${row[1]}（已用 ${row[4]}）`;
  } catch {
    // ignore
  }
  return "未知";
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

async function runDaemon(outRoot: string): Promise<void> {
  const cfg = requireTelegramConfig();
  const root = expand(outRoot);
  await mkdir(root, { recursive: true });

  const activePublishes = new Set<string>();
  let activeDailyRun: string | null = null;
  let activeLogin = false;
  let activeAnalytics = false;
  let offset = await loadOffset();

  const hermesCfg = resolveHermesBridgeConfig();
  let hermesSessionId = hermesCfg.enabled ? await loadHermesSessionId() : null;
  const hermesQueue: Array<{ prompt: string; imagePath: string | null }> = [];
  let hermesBusy = false;
  let hermesActiveChild: ChildProcess | null = null;
  let hermesAbortedByUser = false;

  const runHermesOnce = (
    prompt: string,
    opts: {
      sessionId: string | null;
      imagePath: string | null;
      onToolUse?: (toolName: string, count: number) => void;
    },
  ): Promise<{ exitCode: number; stdout: string; stderr: string }> =>
    new Promise((resolve, reject) => {
      const args = buildHermesChatArgs(hermesCfg, {
        sessionId: opts.sessionId,
      });
      const child = spawn(hermesCfg.bin, args, {
        cwd: hermesCfg.workdir,
        env: buildHermesChildEnv(),
        stdio: ["pipe", "pipe", "pipe"],
      });
      hermesActiveChild = child;

      let stdout = "";
      let stderr = "";
      let lineBuf = "";
      let toolCount = 0;

      const killTimer = setTimeout(() => {
        try {
          child.kill("SIGTERM");
          setTimeout(() => {
            try {
              child.kill("SIGKILL");
            } catch {
              // ignore
            }
          }, 5_000).unref();
        } catch {
          // ignore
        }
      }, (hermesCfg.runBudgetSec + 45) * 1000);

      child.stdout.on("data", (chunk: Buffer) => {
        const s = chunk.toString("utf8");
        stdout += s;
        lineBuf += s;
        let idx = lineBuf.indexOf("\n");
        while (idx !== -1) {
          const line = lineBuf.slice(0, idx).trim();
          lineBuf = lineBuf.slice(idx + 1);
          if (line.startsWith("{")) {
            try {
              const ev = JSON.parse(line) as { type?: unknown; name?: unknown };
              if (ev.type === "tool_use" && typeof ev.name === "string" && ev.name.trim()) {
                toolCount += 1;
                opts.onToolUse?.(ev.name.trim(), toolCount);
              }
            } catch {
              // ignore non-json lines
            }
          }
          idx = lineBuf.indexOf("\n");
        }
      });

      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
        if (stderr.length > 16_000) stderr = stderr.slice(-8_000);
      });

      child.stdin.on("error", () => {});
      child.stdin.end(formatHermesPromptWithImage(prompt, opts.imagePath));

      child.on("error", (err) => {
        clearTimeout(killTimer);
        if (hermesActiveChild === child) hermesActiveChild = null;
        reject(err);
      });

      child.on("close", (code) => {
        clearTimeout(killTimer);
        if (hermesActiveChild === child) hermesActiveChild = null;
        resolve({ exitCode: code ?? 1, stdout, stderr: stderr.trim() });
      });
    });

  const executeHermesItem = async (item: { prompt: string; imagePath: string | null }): Promise<void> => {
    hermesAbortedByUser = false;
    await tgSendChatAction(cfg, "typing");
    const typingTimer = setInterval(() => {
      void tgSendChatAction(cfg, "typing");
    }, 4_500);

    let statusMsgId: number | null = null;
    let statusCreatingPromise: Promise<void> | null = null;
    let finished = false;
    let lastStatusUpdateMs = 0;
    const seenTools: string[] = [];

    const updateProgressStatus = (statusText: string) => {
      if (finished) return;
      const now = Date.now();
      if (statusMsgId === null) {
        if (statusCreatingPromise) return;
        lastStatusUpdateMs = now;
        statusCreatingPromise = tgSendMessage(cfg, statusText)
          .then((m) => {
            statusMsgId = m.message_id;
          })
          .catch(() => {})
          .finally(() => {
            statusCreatingPromise = null;
          });
      } else if (now - lastStatusUpdateMs >= 6_000) {
        lastStatusUpdateMs = now;
        void tgEditMessageText(cfg, statusMsgId, statusText);
      }
    };

    const clearProgressStatus = async () => {
      finished = true;
      clearTimeout(slowTimer);
      clearInterval(typingTimer);
      if (statusCreatingPromise) await statusCreatingPromise;
      if (statusMsgId !== null) {
        await tgDeleteMessage(cfg, statusMsgId);
        statusMsgId = null;
      }
    };

    const slowTimer = setTimeout(() => {
      const toolsLabel = seenTools.length ? `（已调用：${seenTools.slice(-3).join(" → ")}）` : "";
      updateProgressStatus(`🤖 Hermes 正在处理${toolsLabel}…\n发送 /stop 可随时中止。`);
    }, 10_000);

    try {
      const onToolUse = (toolName: string, count: number) => {
        seenTools.push(toolName);
        if (statusMsgId !== null || count >= 2) {
          const uniq = seenTools.slice(-4).join(" → ");
          updateProgressStatus(`🤖 Hermes 正在执行工具（第 ${count} 步：${uniq}）…\n发送 /stop 可随时中止。`);
        }
      };

      const usedSessionId = hermesSessionId;
      let run = await runHermesOnce(item.prompt, {
        sessionId: usedSessionId,
        imagePath: item.imagePath,
        onToolUse,
      });
      let parsed = parseHermesStreamOutput(run.stdout);

      if (
        !hermesAbortedByUser &&
        usedSessionId &&
        (run.exitCode !== 0 || (parsed.exitCode !== null && parsed.exitCode !== 0)) &&
        (!parsed.text || isStaleHermesSessionError(run.stderr, parsed))
      ) {
        console.error(`[tg-bot] Hermes resume failed for ${usedSessionId}; starting fresh session...`);
        hermesSessionId = null;
        await saveHermesSessionId(null).catch(() => {});
        run = await runHermesOnce(item.prompt, {
          sessionId: null,
          imagePath: item.imagePath,
          onToolUse,
        });
        parsed = parseHermesStreamOutput(run.stdout);
      }

      if (parsed.sessionId) {
        hermesSessionId = parsed.sessionId;
        await saveHermesSessionId(parsed.sessionId).catch(() => {});
      }

      await clearProgressStatus();

      if (hermesAbortedByUser) {
        await tgSendMessage(cfg, "⏹️ 已中止当前 Hermes 任务。");
        return;
      }

      const effectiveExit = parsed.exitCode ?? run.exitCode;
      if (parsed.text) {
        await tgSendMessage(cfg, parsed.text);
      } else if (effectiveExit !== 0) {
        const detail = redactSecrets(parsed.error || run.stderr || `exit code ${effectiveExit}`).slice(-1200);
        await tgSendMessage(cfg, `❌ Hermes 执行失败（exit ${effectiveExit}）：\n\n${detail}\n\n可发送 /new 重置会话后重试。`);
      } else {
        await tgSendMessage(cfg, "（Hermes 已完成，无文本输出）");
      }
    } catch (err) {
      await clearProgressStatus();
      if (hermesAbortedByUser) {
        await tgSendMessage(cfg, "⏹️ 已中止当前 Hermes 任务。");
      } else {
        const detail = redactSecrets(err instanceof Error ? err.message : String(err));
        await tgSendMessage(cfg, `❌ Hermes 调用异常：${detail}`);
      }
    } finally {
      await clearProgressStatus();
      if (item.imagePath) {
        await rm(item.imagePath, { force: true }).catch(() => {});
      }
    }
  };

  const drainHermesQueue = (): void => {
    if (hermesBusy) return;
    const next = hermesQueue.shift();
    if (!next) return;
    hermesBusy = true;
    void executeHermesItem(next).finally(() => {
      hermesBusy = false;
      drainHermesQueue();
    });
  };

  const enqueueHermesPrompt = async (prompt: string, imagePath: string | null): Promise<void> => {
    if (!hermesCfg.enabled) {
      if (imagePath) await rm(imagePath, { force: true }).catch(() => {});
      await tgSendMessage(cfg, "Hermes Agent 桥接当前已关闭（HERMES_BRIDGE_ENABLED=false）。");
      return;
    }
    if (hermesBusy || hermesQueue.length > 0) {
      await tgSendMessage(cfg, `📥 已加入队列（前方 ${hermesQueue.length + (hermesBusy ? 1 : 0)} 条），完成后会自动继续处理；发送 /stop 可中止当前任务。`);
    }
    hermesQueue.push({ prompt, imagePath });
    drainHermesQueue();
  };

  const sendFactCheck = async (date: string): Promise<void> => {
    const report = await readOptJson<{
      totalClaims?: number;
      needsReviewCount?: number;
      checkTimeCount?: number;
      verifiedCount?: number;
      claims?: Array<{ beatId: string; claim: string; status: string; category: string; context?: string; note?: string }>;
    }>(path.join(root, date, "fact-check.json"));
    if (!report) {
      await tgSendMessage(cfg, `未找到 ${date} 的 fact-check.json（旧版渲染未生成事实核验）。`);
      return;
    }
    const claims = report.claims ?? [];
    const icon = (s: string) => (s === "needs_review" ? "🔴" : s === "check_time" ? "🟡" : "🟢");
    const order = (s: string) => (s === "needs_review" ? 0 : s === "check_time" ? 1 : 2);
    const flagged = [...claims].sort((a, b) => order(a.status) - order(b.status));
    const lines = [
      `🔍 ${date} 五秒事实核验`,
      `🔴 ${report.needsReviewCount ?? 0} 待核验 · 🟡 ${report.checkTimeCount ?? 0} 时效词 · 🟢 ${report.verifiedCount ?? 0} 已对齐（共 ${report.totalClaims ?? claims.length} 处）`,
      "",
      ...flagged.slice(0, 30).map((c) => {
        const ctx = (c.context ?? "").replace(/\s+/g, " ").slice(0, 48);
        return `${icon(c.status)} [${c.beatId}] ${c.claim}${ctx ? ` — “${ctx}”` : ""}${c.note && c.status !== "verified" ? `（${c.note.slice(0, 40)}）` : ""}`;
      }),
      ...(flagged.length > 30 ? [`…其余 ${flagged.length - 30} 处见 fact-check.json`] : []),
    ];
    await tgSendMessage(cfg, lines.join("\n"));
  };

  const sendPublishPack = async (date: string): Promise<void> => {
    const md = (await readOptText(path.join(root, date, "PUBLISH_PACK.md"))).trim();
    if (!md) {
      await tgSendMessage(cfg, `未找到 ${date} 的 PUBLISH_PACK.md（旧版渲染未生成多平台文案包）。`);
      return;
    }
    // tgSendMessage chunks automatically under Telegram's 4096-char limit.
    await tgSendMessage(cfg, `📦 ${date} 多平台文案包\n\n${md}`);
  };

  const triggerAnalytics = async (): Promise<void> => {
    if (activeAnalytics) {
      await tgSendMessage(cfg, "⏳ 数据复盘正在运行中，完成后会自动推送摘要。");
      return;
    }
    activeAnalytics = true;
    await tgSendMessage(cfg, "📊 已在 mini 启动视频号数据采集与 AI 复盘（登录过期时会发送实时二维码）…");
    void (async () => {
      try {
        const args = [
          "--env-file-if-exists=.env",
          path.join(HERE, "wechat-video-analytics.ts"),
          "--out-root", root,
          "--days", "14",
          "--telegram-live-login",
          "--notify",
        ];
        const res = await runProcess(process.execPath, args, { cwd: REPO_ROOT, env: process.env });
        if (res.code !== 0 && res.code !== EXIT_AUTH_REQUIRED) {
          const tail = redactSecrets(res.tail || `exit code ${res.code}`).slice(-1000);
          await tgSendMessage(cfg, `❌ 数据复盘失败（exit ${res.code}）：\n\n${tail}`);
        }
      } catch (err) {
        await tgSendMessage(cfg, `❌ 数据复盘异常：${redactSecrets(err instanceof Error ? err.message : String(err))}`);
      } finally {
        activeAnalytics = false;
      }
    })();
  };

  const buildLoginKeyboard = (): TgInlineKeyboardMarkup => ({
    inline_keyboard: [[{ text: "🔐 实时扫码登录", callback_data: "login:live" }]],
  });

  const buildReviewWithLoginKeyboard = (date: string): TgInlineKeyboardMarkup => ({
    inline_keyboard: [
      ...buildReviewKeyboard(date).inline_keyboard,
      [{ text: "🔐 实时扫码登录", callback_data: "login:live" }],
    ],
  });

  const triggerLiveLogin = async (): Promise<void> => {
    if (activeLogin) {
      await tgSendMessage(cfg, "⏳ 已有实时扫码窗口正在等待中，请直接扫描刚发出的实时二维码。");
      return;
    }
    activeLogin = true;
    await tgSendMessage(cfg, "🔐 正在 mini 打开视频号实时登录会话，几秒内发送实时二维码…");
    void (async () => {
      try {
        const args = [
          "--env-file-if-exists=.env",
          path.join(HERE, "wechat-video-publish.ts"),
          "--login-live",
          "--telegram-live-login",
        ];
        const res = await runProcess(process.execPath, args, { cwd: REPO_ROOT, env: process.env });
        if (res.code !== 0 && res.code !== EXIT_AUTH_REQUIRED) {
          const tail = redactSecrets(res.tail || `exit code ${res.code}`).slice(-1000);
          await tgSendMessage(cfg, `❌ 获取实时二维码失败（exit ${res.code}）：\n\n${tail}`, buildLoginKeyboard());
        } else if (res.code === EXIT_AUTH_REQUIRED) {
          // wechat-video-publish.ts already sent timeout/expiry notice; surface a 1-tap retry button.
          await tgSendMessage(cfg, "如需重新获取实时登录二维码，点击下方按钮即可：", buildLoginKeyboard());
        }
      } catch (err) {
        await tgSendMessage(
          cfg,
          `❌ 实时扫码登录异常：${redactSecrets(err instanceof Error ? err.message : String(err))}`,
          buildLoginKeyboard(),
        );
      } finally {
        activeLogin = false;
      }
    })();
  };

  const stopCtrl = new AbortController();
  const shutdown = (sig: string) => {
    console.error(`[tg-bot] Received ${sig}, shutting down cleanly...`);
    if (hermesActiveChild) {
      try {
        hermesActiveChild.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
    stopCtrl.abort();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  await tgSetMyCommands(cfg);
  console.error(
    `[tg-bot] Long-polling started (outRoot=${root}, offset=${offset}, ownerChatId=configured, hermes=${hermesCfg.enabled ? `enabled(bin=${hermesCfg.bin}, cwd=${hermesCfg.workdir}, session=${hermesSessionId ?? "new"})` : "disabled"})`,
  );

  const handlePublishCallback = async (
    cb: TgCallbackQuery,
    date: string,
    scheduleHHMM: string | null,
  ): Promise<void> => {
    if (!DATE_RE.test(date)) {
      await tgAnswerCallback(cfg, cb.id, "日期参数无效");
      return;
    }
    if (activePublishes.has(date)) {
      await tgAnswerCallback(cfg, cb.id, "⏳ 该期正在发表中，请勿重复点击");
      return;
    }

    const dir = path.join(root, date);
    const mp4 = await findMp4InDir(dir);
    if (!mp4) {
      await tgAnswerCallback(cfg, cb.id, `未找到 ${date} 的成片目录`);
      return;
    }

    let scheduleArg: string | null = null;
    if (scheduleHHMM) {
      const m = /^(\d{2})(\d{2})$/.exec(scheduleHHMM);
      const hh = m ? Number(m[1]) : -1;
      const mm = m ? Number(m[2]) : -1;
      if (!m || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
        await tgAnswerCallback(cfg, cb.id, "定时时间格式无效");
        return;
      }
      scheduleArg = `${m[1]}:${m[2]}`;
    }

    activePublishes.add(date);
    const actionLabel = scheduleArg ? `定时 ${scheduleArg} 发表` : "立即发表";
    await tgAnswerCallback(cfg, cb.id, `⏳ 正在触发 mini ${actionLabel}…`);

    const baseCaption = cb.message?.caption ?? cb.message?.text ?? `🎬 AI 早报 · ${date}`;
    await tgUpdateCard(cfg, cb.message, `${baseCaption}\n\n⏳ 正在触发 mini ${actionLabel}…`);

    // Run publish asynchronously so polling loop remains responsive
    void (async () => {
      try {
        const args = [
          "--env-file-if-exists=.env",
          path.join(HERE, "wechat-video-publish.ts"),
          "--dir", dir,
          "--mode", "publish",
          "--telegram-live-login",
          "--human-approved",
          ...(scheduleArg ? ["--schedule-time", scheduleArg] : []),
        ];
        const env: NodeJS.ProcessEnv = {
          ...process.env,
          WECHAT_VIDEO_AUTOPUBLISH_ENABLED: "true",
        };
        const startedMs = Date.now();
        const res = await runProcess(process.execPath, args, { cwd: REPO_ROOT, env });
        const status = await readOptJson<PublishStatusRecord>(path.join(dir, "publish-status.json"));
        const pinned = (await readOptText(path.join(dir, "pinned-comment.txt"))).trim();

        if (res.code === 0) {
          const finalHeadline = status?.status === "scheduled"
            ? `⏰ 已设定时发表（${status.detail}）`
            : status?.status === "draft"
              ? `📝 质检/安全阀降级为草稿：${status.detail}`
              : `✅ 已完成发表（${date}）`;

          await tgUpdateCard(cfg, cb.message, `${baseCaption}\n\n${finalHeadline}`);

          const shot = status?.screenshotPath && (await fileSize(status.screenshotPath)) > 512
            ? status.screenshotPath
            : (await fileSize(path.join(dir, "publish-result.png"))) > 512
              ? path.join(dir, "publish-result.png")
              : null;

          if (shot) {
            await tgSendPhoto(cfg, shot, `${finalHeadline}\n时间：${beijingDate(Date.now())} ${beijingTime(Date.now())}`);
          } else {
            await tgSendMessage(cfg, `${finalHeadline}\n时间：${beijingDate(Date.now())} ${beijingTime(Date.now())}`);
          }

          if (pinned) {
            await tgSendMessage(cfg, pinned);
          }
        } else if (res.code === EXIT_AUTH_REQUIRED) {
          // With --telegram-live-login, wechat-video-publish.ts kept the browser alive and already notified on QR timeout/expiry.
          // Do NOT re-send a dead static auth-expired.png QR screenshot; restore buttons + live login retry instead.
          await tgUpdateCard(cfg, cb.message, `${baseCaption}\n\n⚠️ 等待实时扫码未完成（可再次点击发布或先点下方扫码登录）`, buildReviewWithLoginKeyboard(date));
        } else {
          const errTail = redactSecrets(res.tail || `exit code ${res.code}`).slice(-1200);
          await tgUpdateCard(cfg, cb.message, `${baseCaption}\n\n❌ 触发失败（exit ${res.code}）`, buildReviewKeyboard(date));
          // Attach freshly captured publish-result.png / publish-error.png so any unhandled modal is immediately visible on mobile.
          let freshShot: string | null = null;
          for (const candidate of [status?.screenshotPath, path.join(dir, "publish-result.png"), path.join(dir, "publish-error.png")]) {
            if (!candidate) continue;
            const st = await stat(candidate).catch(() => null);
            if (st && st.isFile() && st.size > 512 && st.mtimeMs >= startedMs - 2_000) {
              freshShot = candidate;
              break;
            }
          }
          const failText = `❌ mini 执行${actionLabel}失败（exit ${res.code}）：\n\n${errTail}`;
          if (freshShot) {
            await tgSendPhoto(cfg, freshShot, failText.slice(0, 980));
          } else {
            await tgSendMessage(cfg, failText);
          }
        }
      } catch (err) {
        const msg = redactSecrets(err instanceof Error ? err.message : String(err));
        await tgUpdateCard(cfg, cb.message, `${baseCaption}\n\n❌ 触发异常`, buildReviewKeyboard(date));
        await tgSendMessage(cfg, `❌ mini 执行${actionLabel}异常：${msg}`);
      } finally {
        activePublishes.delete(date);
      }
    })();
  };

  const handleCallback = async (cb: TgCallbackQuery): Promise<void> => {
    const chatId = cb.message?.chat.id;
    if (chatId === undefined || String(chatId) !== cfg.chatId) return; // Strict single-owner guard

    const data = (cb.data ?? "").trim();
    const pubNow = /^pub:now:(\d{4}-\d{2}-\d{2})$/.exec(data);
    if (pubNow) {
      await handlePublishCallback(cb, pubNow[1]!, null);
      return;
    }

    const pubSched = /^pub:sched:(\d{4}-\d{2}-\d{2}):(\d{4})$/.exec(data);
    if (pubSched) {
      await handlePublishCallback(cb, pubSched[1]!, pubSched[2]!);
      return;
    }

    const pinMatch = /^pin:(\d{4}-\d{2}-\d{2})$/.exec(data);
    if (pinMatch) {
      const pinned = (await readOptText(path.join(root, pinMatch[1]!, "pinned-comment.txt"))).trim();
      await tgAnswerCallback(cfg, cb.id, pinned ? "已发送置顶评论" : "未找到置顶评论");
      await tgSendMessage(cfg, pinned || `未找到 ${pinMatch[1]} 的 pinned-comment.txt`);
      return;
    }

    const capMatch = /^cap:(\d{4}-\d{2}-\d{2})$/.exec(data);
    if (capMatch) {
      const cap = (await readOptText(path.join(root, capMatch[1]!, "caption.txt"))).trim();
      await tgAnswerCallback(cfg, cb.id, cap ? "已发送完整简介" : "未找到简介");
      await tgSendMessage(cfg, cap || `未找到 ${capMatch[1]} 的 caption.txt`);
      return;
    }

    const keepMatch = /^keep:(\d{4}-\d{2}-\d{2})$/.exec(data);
    if (keepMatch) {
      await tgAnswerCallback(cfg, cb.id, "已确认仅保留草稿");
      const baseCaption = cb.message?.caption ?? cb.message?.text ?? `🎬 AI 早报 · ${keepMatch[1]}`;
      await tgUpdateCard(cfg, cb.message, `${baseCaption}\n\n🗑️ 已确认仅保留草稿（随时发送 /latest 重新调出发表面板）。`);
      return;
    }

    if (data === "login:live") {
      await tgAnswerCallback(cfg, cb.id, activeLogin ? "已有扫码会话等待中" : "🔐 正在获取实时二维码…");
      await triggerLiveLogin();
      return;
    }

    const factMatch = /^fact:(\d{4}-\d{2}-\d{2})$/.exec(data);
    if (factMatch) {
      await tgAnswerCallback(cfg, cb.id, "正在发送事实核验清单…");
      await sendFactCheck(factMatch[1]!);
      return;
    }

    const packMatch = /^pack:(\d{4}-\d{2}-\d{2})$/.exec(data);
    if (packMatch) {
      await tgAnswerCallback(cfg, cb.id, "正在发送多平台文案包…");
      await sendPublishPack(packMatch[1]!);
      return;
    }

    if (data === "analytics:run") {
      await tgAnswerCallback(cfg, cb.id, activeAnalytics ? "数据复盘运行中" : "📊 正在启动数据复盘…");
      await triggerAnalytics();
      return;
    }

    await tgAnswerCallback(cfg, cb.id, "未知操作");
  };

  const handleMessage = async (msg: TgMessage): Promise<void> => {
    if (String(msg.chat.id) !== cfg.chatId) return; // Strict single-owner guard

    const route = classifyTelegramMessage(msg);
    if (route.kind === "ignore") return;

    if (route.kind === "hermes") {
      let imagePath: string | null = null;
      if (route.hasPhoto && msg.photo?.length) {
        try {
          imagePath = await tgDownloadPhoto(cfg, msg.photo);
        } catch (err) {
          await tgSendMessage(cfg, `❌ 下载图片失败：${redactSecrets(err instanceof Error ? err.message : String(err))}`);
          return;
        }
      }
      await enqueueHermesPrompt(route.prompt, imagePath);
      return;
    }

    const { cmd, argDate } = route;

    if (cmd === "/help" || cmd === "/start") {
      await tgSendMessage(
        cfg,
        [
          "🤖 e/acc Mac mini 助手（视频号审片 + 完整 Hermes Agent）",
          "",
          "💬 Hermes Agent（直接发文字、图片或原生斜杠命令）：",
          "• 直接发送问题、指令或截图，自动路由到 mini 上的 Hermes Agent",
          "• 透传全部 Hermes 原生命令：/model、/reasoning、/usage、/skills、/memory、/compact、/<技能名> 等",
          "• 需调用 Hermes 自带 /status 或 /help 时，可发 /agent /status 或 /agent /help",
          "/new — 清空上下文，开启新的 Hermes 对话",
          "/stop — 中止当前正在运行的 Hermes 任务",
          "",
          "🎬 视频号 AI 早报快捷指令：",
          "/status — 查看今日成片、质检、草稿状态、磁盘空间与 Hermes 会话",
          "/latest [YYYY-MM-DD] — 推送最新一期（或指定日期）成片预览 + 一键发表面板",
          "/pack [YYYY-MM-DD] — 发送多平台文案包（视频号 / X / 小红书 / B站 / YouTube / 抖音）",
          "/analytics — 采集视频号数据并生成 AI 复盘",
          "/login — 获取视频号实时二维码，手机扫码刷新 mini 登录态",
          "/run [YYYY-MM-DD] — 远程触发 mini 重新生成并推送审片包",
          "/help — 显示本帮助",
        ].join("\n"),
      );
      return;
    }

    if (cmd === "/new" || cmd === "/reset") {
      hermesSessionId = null;
      await saveHermesSessionId(null).catch(() => {});
      await tgSendMessage(cfg, "🆕 已重置 Hermes 会话，下一条消息将开启全新上下文。");
      return;
    }

    if (cmd === "/stop") {
      const queuedCount = hermesQueue.length;
      while (hermesQueue.length > 0) {
        const dropped = hermesQueue.shift();
        if (dropped?.imagePath) await rm(dropped.imagePath, { force: true }).catch(() => {});
      }
      if (hermesActiveChild) {
        hermesAbortedByUser = true;
        try {
          hermesActiveChild.kill("SIGTERM");
          const childRef = hermesActiveChild;
          setTimeout(() => {
            try {
              childRef.kill("SIGKILL");
            } catch {
              // ignore
            }
          }, 3_000).unref();
        } catch {
          // ignore
        }
        await tgSendMessage(cfg, `🛑 正在中止当前 Hermes 任务${queuedCount > 0 ? `（并清空 ${queuedCount} 条排队消息）` : ""}…`);
      } else {
        await tgSendMessage(cfg, "当前没有运行中的 Hermes 任务。");
      }
      return;
    }

    if (cmd === "/login") {
      await triggerLiveLogin();
      return;
    }

    if (cmd === "/analytics") {
      await triggerAnalytics();
      return;
    }

    if (cmd === "/pack") {
      const targetDir = await findLatestRenderDir(root, argDate);
      if (!targetDir) {
        await tgSendMessage(cfg, `未找到${argDate ? ` ${argDate} 的` : "可用的"}成片目录（${root}）。`);
        return;
      }
      await sendPublishPack(path.basename(targetDir));
      return;
    }

    if (cmd === "/status") {
      const today = beijingDate(Date.now());
      const nowTime = beijingTime(Date.now());
      const latestDir = await findLatestRenderDir(root, argDate);
      const disk = diskSummary(root);
      const hermesStatusLine = !hermesCfg.enabled
        ? "🤖 Hermes Agent：已关闭"
        : `🤖 Hermes Agent：${hermesBusy ? `处理中（排队 ${hermesQueue.length}）` : "空闲"} ｜ 会话：${hermesSessionId ? hermesSessionId.slice(0, 18) : "新会话"}`;
      if (!latestDir) {
        await tgSendMessage(
          cfg,
          `📊 mini 状态（${today} ${nowTime}）\n目录 ${root} 暂无已渲染成片。\n💾 磁盘：${disk}\n运行中任务：${activeDailyRun ?? "无"}\n${hermesStatusLine}`,
        );
        return;
      }
      const info = await loadDirSummary(latestDir);
      const pacing = info.metrics?.pacing;
      const dur = typeof info.metrics?.durationSec === "number" ? `${info.metrics.durationSec.toFixed(1)}s` : "未知";
      const score = typeof info.metrics?.qualityScore === "number" ? `${info.metrics.qualityScore}/100` : "—";
      await tgSendMessage(
        cfg,
        [
          `📊 mini 状态（${today} ${nowTime}）`,
          `📅 最近一期：${info.date}`,
          `📌 标题：${info.title}`,
          `🎬 成片：${dur} (${(info.mp4Bytes / 1024 / 1024).toFixed(1)} MB) ｜ 分镜分：${score}`,
          ...(pacing ? [`开场 ${pacing.hookSec.toFixed(1)} 秒 ${pacing.note}`.trim()] : []),
          `🔍 质检：${info.checkText || "未检"}`,
          `📮 发布状态：${formatStatusLabel(info.publishStatus)}${info.publishStatus?.updatedAt ? ` (${info.publishStatus.updatedAt})` : ""}`,
          `💾 磁盘：${disk}`,
          `⚙️ 进行中：发表=${activePublishes.size ? [...activePublishes].join(",") : "无"} ｜ 生成=${activeDailyRun ?? "无"}`,
          hermesStatusLine,
        ].join("\n"),
      );
      return;
    }

    if (cmd === "/latest") {
      const targetDir = await findLatestRenderDir(root, argDate);
      if (!targetDir) {
        await tgSendMessage(cfg, `未找到${argDate ? ` ${argDate} 的` : "可用的"}成片目录（${root}）。可发送 /run 触发生成。`);
        return;
      }
      await tgSendMessage(cfg, `⏳ 正在上传 ${path.basename(targetDir)} 预览视频与封面…`);
      try {
        await sendTelegramReviewPackage(targetDir);
      } catch (err) {
        await tgSendMessage(cfg, `❌ 推送审片包失败：${redactSecrets(err instanceof Error ? err.message : String(err))}`);
      }
      return;
    }

    if (cmd === "/run") {
      const targetDate = argDate ?? beijingDate(Date.now());
      if (activeDailyRun) {
        await tgSendMessage(cfg, `⏳ ${activeDailyRun} 的生成任务正在运行中，请稍候完成后再试。`);
        return;
      }
      activeDailyRun = targetDate;
      await tgSendMessage(cfg, `🚀 已在 mini 启动 ${targetDate} AI 早报全流程生成（--force），完成后自动推送审片包…`);

      void (async () => {
        try {
          const args = [
            "--env-file-if-exists=.env",
            path.join(HERE, "wechat-video-daily.ts"),
            "--date", targetDate,
            "--out-root", root,
            "--force",
            "--skip-telegram-review",
          ];
          const res = await runProcess(process.execPath, args, { cwd: REPO_ROOT, env: process.env });
          const outDir = path.join(root, targetDate);
          if ((res.code === 0 || res.code === EXIT_AUTH_REQUIRED) && (await findMp4InDir(outDir))) {
            await sendTelegramReviewPackage(outDir);
            if (res.code === EXIT_AUTH_REQUIRED) {
              await tgSendMessage(
                cfg,
                `⚠️ ${targetDate} 成片已就绪并推送上方审片，视频号登录态已过期；直接点击上方「✅ 立即发表」（会自动发实时二维码并续传）或先点下方实时扫码登录：`,
                buildLoginKeyboard(),
              );
            }
          } else {
            const tail = redactSecrets(res.tail || `exit code ${res.code}`).slice(-1400);
            await tgSendMessage(cfg, `❌ ${targetDate} 生成流水线失败（exit ${res.code}）：\n\n${tail}`);
          }
        } catch (err) {
          await tgSendMessage(cfg, `❌ ${targetDate} 生成流水线异常：${redactSecrets(err instanceof Error ? err.message : String(err))}`);
        } finally {
          activeDailyRun = null;
        }
      })();
      return;
    }

    await tgSendMessage(cfg, "未识别命令，发送 /help 查看可用指令。");
  };

  let backoffMs = 2_000;
  while (!stopCtrl.signal.aborted) {
    try {
      const updates = await tgJson<TgUpdate[]>(
        cfg,
        "getUpdates",
        {
          offset,
          timeout: 18,
          allowed_updates: ["message", "callback_query"],
        },
        { timeoutMs: 26_000, signal: stopCtrl.signal },
      );
      backoffMs = 2_000;

      for (const u of updates) {
        if (u.update_id >= offset) {
          offset = u.update_id + 1;
          await saveOffset(offset).catch(() => {});
        }
        try {
          if (u.callback_query) await handleCallback(u.callback_query);
          else if (u.message) await handleMessage(u.message);
        } catch (err) {
          console.error(`[tg-bot] Update #${u.update_id} handler error: ${redactSecrets(err instanceof Error ? err.message : String(err))}`);
        }
      }
    } catch (err) {
      if (stopCtrl.signal.aborted) break;
      const msg = redactSecrets(err instanceof Error ? err.message : String(err));
      console.error(`[tg-bot] getUpdates error (${msg}); retrying in ${backoffMs / 1000}s...`);
      await sleep(backoffMs, stopCtrl.signal);
      backoffMs = Math.min(30_000, backoffMs * 2);
    }
  }

  console.error("[tg-bot] Exited cleanly.");
}

// ── CLI Entrypoint ────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  let sendReviewDir: string | undefined;
  let outRoot = DEFAULT_OUT_ROOT;

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!;
    if (a === "--help" || a === "-h") {
      console.log(
        "Usage:\n" +
          "  node --env-file-if-exists=.env scripts/wechat-video-telegram-bot.ts --send-review <outDir>\n" +
          "  node --env-file-if-exists=.env scripts/wechat-video-telegram-bot.ts [--daemon] [--out-root ~/Movies/e-acc-daily]",
      );
      return;
    } else if (a === "--send-review" && argv[i + 1]) {
      sendReviewDir = argv[++i]!;
    } else if (a === "--out-root" && argv[i + 1]) {
      outRoot = argv[++i]!;
    } else if (a === "--daemon") {
      // default mode
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }

  if (sendReviewDir) {
    const result = await sendTelegramReviewPackage(sendReviewDir);
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  await runDaemon(outRoot);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(`[tg-bot] Fatal: ${redactSecrets(err instanceof Error ? err.message : String(err))}`);
    process.exit(1);
  });
}
