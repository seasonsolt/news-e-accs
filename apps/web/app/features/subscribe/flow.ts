import { currentDistribution } from "../../lib/distribution.ts";
// The newsletter form's one request, and the anonymous funnel counts that go with it.
// Double opt-in is unchanged: 202 means a confirmation letter was accepted, not that the reader is subscribed.
import { subscribeErrorReason, subscribeEventTarget, type SubscribeConfirmation, type SubscribeErrorReason, type SubscribeFunnelEvent, type SubscribeLocale, type SubscribeSource } from "@aihot/contracts/subscribe";
import { recordEngagement } from "../../lib/engagement.ts";
import type { Locale } from "../../lib/locale";

export interface SubscribeFailure {
  detail: string;
  reason: SubscribeErrorReason;
  /** True when the caller's AbortSignal cancelled the request (e.g. route navigation), not a real network drop. */
  aborted?: true;
}

const SUBSCRIBE_TIMEOUT_MS = 15_000;
const NETWORK_RETRY_DELAY_MS = 600;

/** One funnel count. The target is source, locale and maybe a reason — never the address. */
export function recordSubscribe(event: SubscribeFunnelEvent, source: SubscribeSource, locale: Locale, reason: SubscribeErrorReason | "" = ""): void {
  const target = subscribeEventTarget(event, { source, locale: locale as SubscribeLocale, reason });
  if (target) recordEngagement(event, target);
}

function requestSignal(caller?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(SUBSCRIBE_TIMEOUT_MS);
  return caller ? AbortSignal.any([caller, timeout]) : timeout;
}

function waitRetry(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function fetchWithNetworkRetry(path: string, body: Record<string, unknown>, caller?: AbortSignal): Promise<Response> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: requestSignal(caller),
      });
    } catch (error) {
      if (caller?.aborted) throw error;
      if (attempt === 0) {
        await waitRetry(NETWORK_RETRY_DELAY_MS, caller);
        continue;
      }
      throw error;
    }
  }
  throw new Error("exhausted network retries");
}

async function post(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<{ status: number; problem: { detail?: unknown; retryAfter?: unknown } }> {
  const res = await fetchWithNetworkRetry(path, body, signal);
  const problem = res.ok ? {} : await res.json().catch(() => ({}));
  return { status: res.status, problem };
}

function failure(status: number, problem: { detail?: unknown; retryAfter?: unknown }, fallback: string): SubscribeFailure {
  return { detail: typeof problem.detail === "string" ? problem.detail : fallback, reason: subscribeErrorReason(status, problem) };
}

/** Accepts only 202. A network failure is `network`; the server's status maps to cap, 503, and the other reasons. */
export async function requestSubscribe(email: string, language: Locale, source: SubscribeSource, options?: { resend?: boolean; signal?: AbortSignal }): Promise<SubscribeFailure | null> {
  try {
    const channel = currentDistribution();
    const { status, problem } = await post("/api/site/newsletter/subscribe", {
      email,
      language,
      source,
      ...(channel ? { channel } : {}),
      ...(options?.resend ? { resend: true } : {}),
    }, options?.signal);
    if (status === 202) return null;
    return failure(status, problem, "暂时无法完成，请稍后再试。");
  } catch {
    if (options?.signal?.aborted) return { detail: "", reason: "network", aborted: true };
    return { detail: "网络好像断了，请稍后再试。", reason: "network" };
  }
}

export async function requestConfirm(token: string, options?: { signal?: AbortSignal }): Promise<SubscribeConfirmation | SubscribeFailure> {
  try {
    const res = await fetchWithNetworkRetry("/api/site/newsletter/confirm", { token }, options?.signal);
    const body = await res.json().catch(() => ({}));
    if (res.status === 200) {
      const result = body as SubscribeConfirmation;
      if (result.first === true) recordSubscribe("subscribe_confirmed", result.source ?? "subscribe_page", result.language);
      return result;
    }
    return failure(res.status, body, "暂时无法完成，请稍后再试。");
  } catch {
    if (options?.signal?.aborted) return { detail: "", reason: "network", aborted: true };
    return { detail: "网络好像断了，请稍后再试。", reason: "network" };
  }
}
