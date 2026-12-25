import { distributionChannel, type DistributionChannel } from "@aihot/contracts/distribution";
// Newsletter sign-up with double opt-in. Subscribing answers the same whether or not the address was
// known (so the form cannot be used to test addresses) and mails a confirmation link; the link opens a
// page that confirms by script (a POST), so mail scanners that only fetch links cannot confirm on a
// reader's behalf.
// Abuse control: the feedback form's source hash and bans, a per-source limit, one letter per address
// per cooldown, and a daily ceiling below the provider's free allowance.
import { subscribeSource, type SubscribeConfirmation, type SubscribeSource } from "@aihot/contracts/subscribe";
import { randomBytes } from "node:crypto";
import { config } from "../config.ts";
import { sql } from "../db.ts";
import { feedbackSourceHash } from "../operations/feedback.ts";
import { siteUrl } from "../publication/links.ts";
import { assignEdition, clearContactUnsubscribe, ResendError, resendConfigured, sendEmail } from "../providers/resend.ts";
import { distributionLanguage, type DistributionLanguage } from "../publication/distribution.ts";
import { confirmationMail } from "./mail.ts";
import { notifySubscriptionConfirmed } from "./notify.ts";

export class NewsletterRejected extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfter?: number;
  constructor(status: number, code: string, message: string, retryAfter?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

/** A second letter to the same address waits this long (a reader who lost the first can ask again). */
export const RESEND_COOLDOWN_MS = 10 * 60_000;
/** Explicit resend click by a pending subscriber is allowed after a shorter cooldown (still bounded by per-IP rate limit and daily cap). */
export const EXPLICIT_RESEND_COOLDOWN_MS = 60_000;
/** Confirmation letters per rolling day; Resend's free plan allows 100 one-off letters a day. */
const DAILY_LETTERS = 90;

const recent = new Map<string, number[]>();
function rateLimit(source: string, perMinute = 5): void {
  const now = Date.now();
  const list = (recent.get(source) ?? []).filter((t) => now - t < 60_000);
  if (list.length >= perMinute) throw new NewsletterRejected(429, "rate_limited", "操作太频繁，请稍后再试。", 60);
  list.push(now);
  recent.set(source, list);
  if (recent.size > 5000) for (const [k, v] of recent) if (v.every((t) => now - t > 60_000)) recent.delete(k);
}

function assertOpen(language: DistributionLanguage): void {
  if (!config.newsletterEnabled || !resendConfigured(language)) throw new NewsletterRejected(503, "unavailable", "订阅暂未开放，请稍后再来。", 3600);
}

export function normalizeEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  return email.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

export const confirmUrl = (token: string, language: DistributionLanguage = "en"): string => siteUrl(`${language === "zh" ? "/zh" : ""}/subscribe?token=${token}`);

/**
 * Locale from the subscribe body. Omitted means English, the page default for an unprefixed URL.
 * Accept-Language is not an input: the form sends the page's locale.
 */
export function subscribeLanguage(value: unknown): DistributionLanguage {
  try { return distributionLanguage(value); }
  catch { throw new NewsletterRejected(400, "invalid_request", "language must be en or zh."); }
}

export async function checkSubscribeRequest(ip: string, userAgent: string, language: DistributionLanguage): Promise<string> {
  const source = feedbackSourceHash(ip, userAgent);
  const [banned] = await sql`SELECT 1 FROM feedback_bans WHERE source_hash = ${source}`;
  if (banned) throw new NewsletterRejected(403, "forbidden", "暂时无法订阅。");
  rateLimit(source);
  assertOpen(language);
  return source;
}

export async function checkDailyLetters(additional = 0): Promise<void> {
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM newsletter_subscribers WHERE confirm_sent_at > now() - interval '1 day'`;
  if (n + additional >= DAILY_LETTERS) throw new NewsletterRejected(429, "rate_limited", "今天订阅的人太多了，请明天再试。", 3600);
}

export async function subscribe(input: { email: string; ip: string; userAgent: string; language?: DistributionLanguage; source?: unknown; channel?: unknown; resend?: boolean }): Promise<{ ok: true }> {
  const email = normalizeEmail(input.email);
  if (!email) throw new NewsletterRejected(400, "invalid_request", "邮箱格式不正确。");
  const language = subscribeLanguage(input.language);
  const signupSource = subscribeSource(input.source);
  const channel = distributionChannel(input.channel);
  const source = await checkSubscribeRequest(input.ip, input.userAgent, language);

  const [previous] = await sql<{ status: string; token: string; language: DistributionLanguage; pending_language: DistributionLanguage | null; confirm_sent_at: Date | null; updated_at: Date }[]>`
    SELECT status, token, language, pending_language, confirm_sent_at, updated_at FROM newsletter_subscribers WHERE email = ${email}`;
  // The letter, and the language confirm() will apply, is this request. The active language and the
  // Resend segments stay as they are until the link is opened.
  const previousRequest = previous ? (previous.pending_language ?? previous.language) : null;
  const changed = previousRequest !== language;
  // A crash after the pending write and before confirm_sent_at still owes this letter.
  const pendingUnmailed = !!previous?.pending_language && previous.pending_language === language
    && !!previous.confirm_sent_at && previous.confirm_sent_at < previous.updated_at;
  const cooldownMs = input.resend && previous?.status === "pending" ? EXPLICIT_RESEND_COOLDOWN_MS : RESEND_COOLDOWN_MS;
  const cooling = !changed && !pendingUnmailed && !!previous?.confirm_sent_at && Date.now() - previous.confirm_sent_at.getTime() < cooldownMs;
  if (cooling) {
    await sql`UPDATE newsletter_subscribers SET signup_source = coalesce(signup_source, ${signupSource}) WHERE email = ${email}`;
    return { ok: true };
  }
  await checkDailyLetters();

  // A different request retires the previous link, so an older letter cannot apply a language it did not offer.
  const token = changed || !previous ? randomBytes(32).toString("base64url") : previous.token;
  const [row] = await sql<{ id: string; token: string; language: DistributionLanguage; pending_language: DistributionLanguage | null }[]>`
    INSERT INTO newsletter_subscribers (email, token, source_hash, language, language_preference_known, pending_language, signup_source, signup_channel)
    VALUES (${email}, ${token}, ${source}, ${language}, true, NULL, ${signupSource}, ${channel})
    ON CONFLICT (email) DO UPDATE SET
      signup_source = coalesce(newsletter_subscribers.signup_source, EXCLUDED.signup_source),
      pending_language = CASE WHEN newsletter_subscribers.language = ${language} THEN NULL ELSE ${language} END,
      token = ${token},
      updated_at = now()
    RETURNING id, token, language, pending_language`;
  const requested = row!.pending_language ?? row!.language;
  const mail = confirmationMail(confirmUrl(row!.token, requested), requested);
  try {
    // One letter per address per cooldown window per language, even if two requests race past the check above.
    await sendEmail({ to: email, ...mail, idempotencyKey: `newsletter-confirm:${row!.id}:${requested}:${Math.floor(Date.now() / cooldownMs)}` });
  } catch (error) {
    if (previous) await sql`UPDATE newsletter_subscribers SET pending_language = ${previous.pending_language}, token = ${previous.token}, updated_at = now() WHERE email = ${email}`;
    console.error(JSON.stringify({ level: "error", msg: "newsletter confirmation failed", error: String(error).slice(0, 300) }));
    throw new NewsletterRejected(503, "temporarily_unavailable", "确认邮件暂时发不出去，请稍后再试。", error instanceof ResendError && error.retryable ? 60 : 3600);
  }
  await sql`UPDATE newsletter_subscribers SET confirm_sent_at = now(), updated_at = now() WHERE id = ${row!.id}`;
  return { ok: true };
}

/** Tracks detached owner confirmation notifications so tests or shutdown hooks can drain them cleanly. */
const pendingNotifications = new Set<Promise<unknown>>();

export async function flushSubscriptionNotifications(): Promise<void> {
  while (pendingNotifications.size > 0) {
    await Promise.allSettled([...pendingNotifications]);
  }
}

export async function confirm(token: string): Promise<SubscribeConfirmation> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new NewsletterRejected(404, "not_found", "确认链接无效，请重新订阅。");
  const [row] = await sql<{ id: string; email: string; language: DistributionLanguage; pending_language: DistributionLanguage | null }[]>`
    SELECT id, email, language, pending_language FROM newsletter_subscribers WHERE token = ${token}`;
  if (!row) throw new NewsletterRejected(404, "not_found", "确认链接无效，请重新订阅。");
  const language = row.pending_language ?? row.language;
  assertOpen(language);
  const unavailable = (error: unknown) => {
    console.error(JSON.stringify({ level: "error", msg: "newsletter confirm failed", error: String(error).slice(0, 300) }));
    return new NewsletterRejected(503, "temporarily_unavailable", "暂时无法完成确认，请稍后再点一次。", 60);
  };
  // Join the requested edition and leave the other before anyone is marked subscribed. A failed
  // removal undoes only a join made here, and the row stays unchanged for a retry.
  let joined;
  try {
    joined = await assignEdition(row.email, language);
  } catch (error) {
    throw unavailable(error);
  }
  // A contact created just now is already subscribed.
  if (joined !== "created") {
    try {
      await clearContactUnsubscribe(row.email);
    } catch (error) {
      // The row keeps its language, so the segments go back to it: the next digest is counted and
      // sent by that language, and a reader who never clicks again still gets the edition the row names.
      if (language !== row.language) {
        try {
          await assignEdition(row.email, row.language);
        } catch (undo) {
          console.error(JSON.stringify({ level: "error", msg: "newsletter segment rollback failed", language: row.language, error: String(undo).slice(0, 300) }));
        }
      }
      throw unavailable(error);
    }
  }
  // The conditional writes claim first confirmation and re-confirmation atomically, including concurrent link opens.
  const outcome = await sql.begin(async (tx) => {
    const first = await tx`UPDATE newsletter_subscribers SET confirmed_at = now()
      WHERE id = ${row.id} AND confirmed_at IS NULL RETURNING id`;
    const reconfirmed = first.length === 0
      ? await tx`UPDATE newsletter_subscribers SET unsubscribed_at = NULL
          WHERE id = ${row.id} AND unsubscribed_at IS NOT NULL RETURNING id`
      : [];
    const [confirmed] = await tx<{ language: DistributionLanguage; signup_source: SubscribeSource | null; signup_channel: DistributionChannel | null }[]>`
      UPDATE newsletter_subscribers
      SET language = ${language}, pending_language = NULL, language_preference_known = true,
          status = 'confirmed', unsubscribed_at = NULL, updated_at = now()
      WHERE id = ${row.id} RETURNING language, signup_source, signup_channel`;
    const shouldNotify = first.length > 0 || reconfirmed.length > 0;
    let totalConfirmed = 0;
    if (shouldNotify) {
      const [counts] = await tx<{ total: number }[]>`
        SELECT count(*)::int AS total FROM newsletter_subscribers
        WHERE status = 'confirmed' AND unsubscribed_at IS NULL`;
      totalConfirmed = counts?.total ?? 0;
    }
    return {
      confirmation: { ok: true as const, first: first.length > 0, language: confirmed!.language, source: confirmed!.signup_source },
      shouldNotify,
      reconfirmed: reconfirmed.length > 0,
      channel: confirmed!.signup_channel,
      totalConfirmed,
    };
  });
  if (outcome.shouldNotify) {
    // Dispatch asynchronously so a slow or timing-out edge notify webhook never delays the reader's confirmation response.
    const task = notifySubscriptionConfirmed({
      email: row.email,
      language: outcome.confirmation.language,
      source: outcome.confirmation.source,
      channel: outcome.channel,
      totalConfirmed: outcome.totalConfirmed,
      confirmedAt: new Date(),
      reconfirmed: outcome.reconfirmed,
    }).catch(() => false);
    pendingNotifications.add(task);
    void task.finally(() => pendingNotifications.delete(task));
  }
  return outcome.confirmation;
}
