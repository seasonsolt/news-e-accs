// Zero-dependency multi-channel notifier for unattended Mac mini 视频号 「AI 早报」 publishing.
// Supports:
//   1. Telegram Bot API (`TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`): sendMessage + sendPhoto (cover-3x4.png)
//   2. WeChat Push (`WECHAT_NOTIFY_WEBHOOK`): auto-detects Server酱 (sctapi.ftqq.com), PushPlus (pushplus.plus),
//      企业微信机器人 (qyapi.weixin.qq.com), or generic JSON webhook
//   3. macOS Notification Center (`osascript`) local fallback
//
// Usage:
//   npm run wechat-video:notify-test
//   node --env-file-if-exists=.env scripts/wechat-video-notify.ts --test [--image path.png]
import { spawn } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { beijingDate, beijingTime } from "@aihot/contracts/time";

export interface NotifyPayload {
  title: string;
  body: string;
  level?: "info" | "success" | "warn" | "error";
  imagePath?: string;
}

export interface ChannelStatus {
  channel: "telegram" | "wechat" | "macos";
  ok: boolean;
  detail: string;
}

export interface NotifyResult {
  sent: ChannelStatus[];
  anyRemoteOk: boolean;
}

async function fileExists(p: string | undefined): Promise<boolean> {
  if (!p) return false;
  return stat(p).then((s) => s.size > 0).catch(() => false);
}

async function sendTelegram(payload: NotifyPayload): Promise<ChannelStatus | null> {
  const token = (process.env.TELEGRAM_BOT_TOKEN ?? "").trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID ?? "").trim();
  if (!token || !chatId) return null;

  const icon = payload.level === "error" ? "❌" : payload.level === "warn" ? "⚠️" : payload.level === "success" ? "✅" : "ℹ️";
  const fullText = `${icon} ${payload.title}\n\n${payload.body}`.trim();

  try {
    if (payload.imagePath && await fileExists(payload.imagePath)) {
      const imgBytes = await readFile(payload.imagePath);
      const ext = path.extname(payload.imagePath).toLowerCase();
      const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
      const form = new FormData();
      form.append("chat_id", chatId);
      form.append("photo", new Blob([imgBytes], { type: mime }), path.basename(payload.imagePath));
      const photoCaption = fullText.length <= 1000 ? fullText : `${icon} ${payload.title}`;
      form.append("caption", photoCaption);
      const res = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(25_000),
      });
      if (!res.ok) {
        return { channel: "telegram", ok: false, detail: `sendPhoto HTTP ${res.status}` };
      }
      if (fullText.length > 1000) {
        const msgRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, text: fullText.slice(0, 4000), disable_web_page_preview: true }),
          signal: AbortSignal.timeout(15_000),
        });
        if (!msgRes.ok) return { channel: "telegram", ok: false, detail: `sendPhoto ok, follow-up sendMessage HTTP ${msgRes.status}` };
      }
      return { channel: "telegram", ok: true, detail: "sendPhoto ok" };
    }

    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: fullText.slice(0, 4000), disable_web_page_preview: true }),
      signal: AbortSignal.timeout(15_000),
    });
    return { channel: "telegram", ok: res.ok, detail: res.ok ? "sendMessage ok" : `sendMessage HTTP ${res.status}` };
  } catch (err) {
    return { channel: "telegram", ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

async function sendWechatWebhook(payload: NotifyPayload): Promise<ChannelStatus | null> {
  const urlStr = (process.env.WECHAT_NOTIFY_WEBHOOK ?? "").trim();
  if (!urlStr) return null;

  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    let bodyObj: Record<string, unknown>;
    let kind: string;

    if (host.includes("ftqq.com")) {
      // Server酱 Turbo (https://sctapi.ftqq.com/<SENDKEY>.send)
      kind = "serverchan";
      bodyObj = { title: payload.title.slice(0, 80), desp: payload.body };
    } else if (host.includes("pushplus.plus")) {
      // PushPlus (https://www.pushplus.plus/send?token=...)
      kind = "pushplus";
      bodyObj = { title: payload.title.slice(0, 80), content: payload.body, template: "markdown" };
    } else if (host.includes("qyapi.weixin.qq.com")) {
      // 企业微信群机器人
      kind = "wecom";
      bodyObj = { msgtype: "markdown", markdown: { content: `### ${payload.title}\n\n${payload.body}` } };
    } else {
      // Generic JSON webhook
      kind = "generic";
      bodyObj = {
        title: payload.title,
        text: payload.body,
        level: payload.level ?? "info",
        timestamp: new Date().toISOString(),
      };
    }

    const res = await fetch(urlStr, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(bodyObj),
      signal: AbortSignal.timeout(15_000),
    });
    return { channel: "wechat", ok: res.ok, detail: `${kind} HTTP ${res.status}` };
  } catch (err) {
    return { channel: "wechat", ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

function sendMacosNotification(payload: NotifyPayload): Promise<ChannelStatus | null> {
  if (process.platform !== "darwin") return Promise.resolve(null);
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ");
  const script = `display notification "${esc(payload.body.slice(0, 180))}" with title "${esc(payload.title.slice(0, 80))}"`;
  return new Promise((resolve) => {
    const child = spawn("osascript", ["-e", script], { stdio: "ignore" });
    child.on("error", () => resolve({ channel: "macos", ok: false, detail: "osascript unavailable" }));
    child.on("close", (code) => resolve({ channel: "macos", ok: code === 0, detail: code === 0 ? "osascript ok" : `osascript exit ${code}` }));
  });
}

/** Sends notification to Telegram, WeChat webhook (if configured), and macOS Notification Center fallback. */
/** Sends a direct Telegram photo or text message without triggering macOS/WeChat fallback channels. */
export async function sendTelegramDirect(options: { text: string; imagePath?: string }): Promise<ChannelStatus | null> {
  const token = (process.env.TELEGRAM_BOT_TOKEN ?? "").trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID ?? "").trim();
  if (!token || !chatId) return null;

  try {
    if (options.imagePath && (await fileExists(options.imagePath))) {
      const imgBytes = await readFile(options.imagePath);
      const ext = path.extname(options.imagePath).toLowerCase();
      const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
      const form = new FormData();
      form.append("chat_id", chatId);
      form.append("photo", new Blob([imgBytes], { type: mime }), path.basename(options.imagePath));
      form.append("caption", options.text.slice(0, 1000));
      const res = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(25_000),
      });
      return { channel: "telegram", ok: res.ok, detail: res.ok ? "sendPhoto ok" : `sendPhoto HTTP ${res.status}` };
    }
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: options.text.slice(0, 4000), disable_web_page_preview: true }),
      signal: AbortSignal.timeout(15_000),
    });
    return { channel: "telegram", ok: res.ok, detail: res.ok ? "sendMessage ok" : `sendMessage HTTP ${res.status}` };
  } catch (err) {
    return { channel: "telegram", ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

export async function notifyVideoEvent(payload: NotifyPayload): Promise<NotifyResult> {
  const [tg, wx, mac] = await Promise.all([
    sendTelegram(payload),
    sendWechatWebhook(payload),
    sendMacosNotification(payload),
  ]);
  const sent = [tg, wx, mac].filter((x): x is ChannelStatus => x !== null);
  const anyRemoteOk = Boolean(tg?.ok || wx?.ok);
  return { sent, anyRemoteOk };
}

async function main(): Promise<void> {
  const isTest = process.argv.includes("--test");
  const imgIdx = process.argv.indexOf("--image");
  const imagePath = imgIdx > 0 ? process.argv[imgIdx + 1] : undefined;
  if (!isTest) {
    console.log("Usage: node --env-file-if-exists=.env scripts/wechat-video-notify.ts --test [--image <path>]");
    process.exit(0);
  }
  const hasTg = Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);
  const hasWx = Boolean(process.env.WECHAT_NOTIFY_WEBHOOK);
  if (!hasTg && !hasWx) {
    console.log("未检测到 TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID 或 WECHAT_NOTIFY_WEBHOOK，将仅发送本机 macOS 通知测试。");
  }
  const now = Date.now();
  const res = await notifyVideoEvent({
    title: "e/acc AI 早报 · 通知通道测试",
    body: `Mac mini 自动发布通知测试成功。\n时间：${beijingDate(now)} ${beijingTime(now)}`,
    level: "success",
    imagePath,
  });
  console.log(JSON.stringify(res, null, 2));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(`wechat-video-notify: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
