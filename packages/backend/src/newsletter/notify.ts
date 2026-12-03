// Owner notification email sent when a reader confirms (or re-confirms) newsletter subscription.
// Dispatches through the edge Worker's internal send_email endpoint authenticated with EDGE_SECRET.
// Never throws: alerting the owner must never fail or delay the reader's confirmation flow.
import type { DistributionChannel } from "@aihot/contracts/distribution";
import type { SubscribeSource } from "@aihot/contracts/subscribe";
import { beijingDate, beijingTime } from "@aihot/contracts/time";
import { SITE } from "@aihot/site";
import { config } from "../config.ts";
import { guardedFetch } from "../lib/http-fetch.ts";
import type { DistributionLanguage } from "../publication/distribution.ts";
import { siteUrl } from "../publication/links.ts";

export interface SubscriptionConfirmationNotice {
  email: string;
  language: DistributionLanguage;
  source: SubscribeSource | null;
  channel: DistributionChannel | null;
  totalConfirmed: number;
  confirmedAt: Date;
  reconfirmed: boolean;
}

const LANGUAGE_LABEL: Record<DistributionLanguage, string> = {
  zh: "中文（zh）",
  en: "English（en）",
};

const CHANNEL_LABEL: Record<DistributionChannel, string> = {
  newsletter: "newsletter（邮件链接）",
  share: "share（分享链接）",
};

export function formatSubscribeNotification(info: SubscriptionConfirmationNotice): { subject: string; text: string } {
  const kind = info.reconfirmed ? "重新订阅确认" : "新订阅确认";
  const langShort = info.language === "zh" ? "中文" : "English";
  const subject = `[${SITE.name}] ${kind}（第 ${info.totalConfirmed} 位 · ${langShort}）`;
  const when = `${beijingDate(info.confirmedAt)} ${beijingTime(info.confirmedAt)} (UTC+8)`;
  const text = [
    `${SITE.name} 有读者完成了邮件订阅确认：`,
    "",
    `- 状态：${info.reconfirmed ? "退订后重新确认" : "首次确认"}`,
    `- 邮箱：${info.email}`,
    `- 语言：${LANGUAGE_LABEL[info.language]}`,
    `- 来源入口：${info.source ?? "未知"}`,
    `- 分发渠道：${info.channel ? CHANNEL_LABEL[info.channel] : "直接访问"}`,
    `- 当前已确认总订阅数：${info.totalConfirmed}`,
    `- 确认时间：${when}`,
    `- 后台查看：${siteUrl("/admin/newsletter")}`,
  ].join("\n");
  return { subject, text };
}

export async function notifySubscriptionConfirmed(info: SubscriptionConfirmationNotice): Promise<boolean> {
  if (!config.subscribeNotifyEnabled) return false;
  if (!config.edgeSecret) {
    console.error(JSON.stringify({ level: "error", msg: "subscribe notify skipped: EDGE_SECRET not configured" }));
    return false;
  }
  const url = config.subscribeNotifyUrl ?? `${config.siteUrl}/_internal/notify-email`;
  const payload = formatSubscribeNotification(info);
  try {
    const res = await guardedFetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json; charset=utf-8",
        "x-eacc-edge": config.edgeSecret,
      },
      body: JSON.stringify(payload),
      timeoutMs: 5_000,
      maxBytes: 16 * 1024,
      maxRedirects: 0,
      route: "direct",
    });
    if (res.status >= 200 && res.status < 300) return true;
    console.error(JSON.stringify({
      level: "error",
      msg: "subscribe notify failed",
      status: res.status,
      body: res.text().slice(0, 300),
    }));
    return false;
  } catch (error) {
    console.error(JSON.stringify({
      level: "error",
      msg: "subscribe notify error",
      error: String(error).slice(0, 300),
    }));
    return false;
  }
}
