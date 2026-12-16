// Mail to the site owner through the edge Worker's /_internal/notify-email (deploy/edge/src/notify.mjs), authenticated
// with EDGE_SECRET and sent by its Cloudflare send_email binding. Subscription notices (newsletter/notify.ts) and,
// without the Feishu alert chat, the operations alerts (notify/feishu.ts sendAlert) go this way.
import { config } from "../config.ts";
import { guardedFetch, type GuardedResponse } from "../lib/http-fetch.ts";

export interface OwnerMail { subject: string; text: string }

/** Sends one mail; the answer is the caller's to judge (the Worker accepts with 202). Throws without EDGE_SECRET. */
export async function postOwnerMail(mail: OwnerMail, timeoutMs: number): Promise<GuardedResponse> {
  if (!config.edgeSecret) throw new Error("EDGE_SECRET not configured");
  return guardedFetch(config.subscribeNotifyUrl ?? `${config.siteUrl}/_internal/notify-email`, {
    method: "POST",
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-eacc-edge": config.edgeSecret,
    },
    body: JSON.stringify(mail),
    timeoutMs,
    maxBytes: 16 * 1024,
    maxRedirects: 0,
    route: "direct",
  });
}
