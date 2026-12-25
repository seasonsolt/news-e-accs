// Resend (newsletter mail): one-off letters (subscription confirmations) and broadcasts to a segment of
// confirmed contacts (the daily issue). Resend's free tier carries this list, so calls are not receipted
// like paid providers; idempotency is the caller's claim row plus Resend's Idempotency-Key.
import { credential } from "../config.ts";
import type { DistributionLanguage } from "../publication/distribution.ts";
import { guardedFetch } from "../lib/http-fetch.ts";

export class ResendError extends Error {
  readonly status: number | null;
  /** Whether the same call may succeed later (rate limit, outage, timeout). */
  readonly retryable: boolean;
  constructor(message: string, status: number | null, retryable: boolean) {
    super(message);
    this.status = status;
    this.retryable = retryable;
  }
}

function base(): string {
  return (credential("integrations", "RESEND_BASE_URL") ?? "https://api.resend.com").replace(/\/$/, "");
}

/** Sender shown to readers; its domain must be verified in Resend. */
export function newsletterFrom(): string {
  return credential("integrations", "NEWSLETTER_FROM") ?? "e/acc Daily <daily@e-acc.ai>";
}

/** Bare mailbox extracted from NEWSLETTER_FROM ("Name <addr>" -> "addr") for an explicit Reply-To header. */
export function newsletterReplyTo(): string {
  const from = newsletterFrom();
  const match = /<([^>]+)>/.exec(from);
  return (match?.[1] ?? from).trim();
}

/** Whether the credentials the newsletter needs are present (the NEWSLETTER_ENABLED valve is separate). */
export function newsletterSegment(language: DistributionLanguage = "zh"): string | null {
  const segment = credential("integrations", language === "en" ? "RESEND_SEGMENT_ID_EN" : "RESEND_SEGMENT_ID");
  // Sharing a segment would send both editions to the same readers.
  const other = credential("integrations", language === "en" ? "RESEND_SEGMENT_ID" : "RESEND_SEGMENT_ID_EN");
  return segment && segment !== other ? segment : null;
}

export function resendConfigured(language: DistributionLanguage = "zh"): boolean {
  return !!credential("integrations", "RESEND_API_KEY") && !!newsletterSegment(language);
}

async function call(method: string, path: string, body?: unknown, idempotencyKey?: string, timeoutMs = 20_000): Promise<{ status: number; json: any }> {
  const key = credential("integrations", "RESEND_API_KEY");
  if (!key) throw new ResendError("RESEND_API_KEY is not configured", null, false);
  const headers: Record<string, string> = { authorization: `Bearer ${key}`, accept: "application/json" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
  let res;
  try {
    res = await guardedFetch(`${base()}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), timeoutMs, maxBytes: 1024 * 1024, route: "direct" });
  } catch (error) {
    throw new ResendError(`resend ${method} ${path}: ${String(error).slice(0, 200)}`, null, true);
  }
  let json: any = null;
  try {
    json = JSON.parse(res.text() || "null");
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

function fail(what: string, r: { status: number; json: any }): never {
  const message = `resend ${what}: HTTP ${r.status} ${String(r.json?.message ?? "").slice(0, 200)}`;
  throw new ResendError(message, r.status, r.status === 429 || r.status >= 500);
}

/**
 * Sends one transactional email with an explicit Idempotency-Key. Retries once on a transient
 * network/timeout/5xx error (safe because the Idempotency-Key deduplicates delivery on Resend).
 */
export async function sendEmail(mail: { to: string; subject: string; html: string; text: string; idempotencyKey: string }): Promise<string> {
  const payload = { from: newsletterFrom(), reply_to: newsletterReplyTo(), to: [mail.to], subject: mail.subject, html: mail.html, text: mail.text };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await call("POST", "/emails", payload, mail.idempotencyKey, 12_000);
      if (r.status === 200 || r.status === 201) return String(r.json?.id ?? "");
      fail("send email", r);
    } catch (error) {
      if (attempt === 0 && error instanceof ResendError && error.retryable) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        continue;
      }
      throw error;
    }
  }
  throw new ResendError("resend send email: exhausted retries", null, true);
}

function segmentId(language: DistributionLanguage): string {
  const segment = newsletterSegment(language);
  if (!segment) throw new ResendError("Distinct newsletter segment is not configured", null, false);
  return segment;
}

/**
 * How an address came to be in a segment: a contact created there, an existing contact added now,
 * or one that was already a member. Only `added` may be undone without touching an earlier choice.
 */
export type SegmentJoin = "created" | "added" | "member";

/**
 * Adds the address to this edition's segment. A missing contact is created already subscribed,
 * because it has never been on a list. An existing contact is left unsubscribed if it was: clearing
 * that flag is a separate step, after the segment membership is the one we want.
 */
export async function addContactToSegment(email: string, language: DistributionLanguage): Promise<SegmentJoin> {
  const segment = segmentId(language);
  const path = `/contacts/${encodeURIComponent(email)}`;
  const existing = await call("GET", path);
  if (existing.status === 404) {
    const created = await call("POST", "/contacts", { email, unsubscribed: false, segments: [{ id: segment }] });
    if (created.status !== 200 && created.status !== 201) fail("create contact", created);
    return "created";
  }
  if (existing.status !== 200) fail("get contact", existing);
  const joined = await call("POST", `${path}/segments/${encodeURIComponent(segment)}`);
  // A contact already in the segment is answered as a conflict; that is the state we want.
  if (joined.status === 409) return "member";
  if (joined.status !== 200 && joined.status !== 201) fail("add contact to segment", joined);
  return "added";
}

/** Takes the address out of this edition's segment. Not being a member (404) is already the result we want. */
export async function removeContactFromSegment(email: string, language: DistributionLanguage): Promise<void> {
  const segment = newsletterSegment(language);
  if (!segment) return;
  const removed = await call("DELETE", `/contacts/${encodeURIComponent(email)}/segments/${encodeURIComponent(segment)}`);
  if (removed.status === 200 || removed.status === 204 || removed.status === 404) return;
  fail("remove contact from segment", removed);
}

/** Clears the contact-wide unsubscribe flag. Call only after segment membership is already correct. */
export async function clearContactUnsubscribe(email: string): Promise<void> {
  const updated = await call("PATCH", `/contacts/${encodeURIComponent(email)}`, { unsubscribed: false });
  if (updated.status !== 200) fail("update contact", updated);
}

/**
 * Puts the address on this edition's segment and takes it off the other. The unsubscribe flag is
 * not touched. A contact created just now is on no other list, so there is nothing to leave. If
 * leaving the other segment fails, a membership added by this call is removed and the error is
 * rethrown, so a failed move does not leave the address on both lists; a membership the contact
 * already had is kept, so a failed retry does not take a reader off the list they are on.
 */
export async function assignEdition(email: string, language: DistributionLanguage): Promise<SegmentJoin> {
  const other: DistributionLanguage = language === "en" ? "zh" : "en";
  const joined = await addContactToSegment(email, language);
  if (joined === "created") return joined;
  try {
    await removeContactFromSegment(email, other);
  } catch (error) {
    if (joined === "added") {
      try {
        await removeContactFromSegment(email, language);
      } catch (undo) {
        console.error(JSON.stringify({ level: "error", msg: "newsletter segment rollback failed", language, error: String(undo).slice(0, 300) }));
      }
    }
    throw error;
  }
  return joined;
}

/**
 * Every contact with whether it is unsubscribed, a hundred a page. Unsubscribing is per contact in
 * Resend, through any issue's link, so it covers both editions' segments.
 */
export async function listContacts(): Promise<Array<{ email: string; unsubscribed: boolean }>> {
  const contacts: Array<{ email: string; unsubscribed: boolean }> = [];
  for (let after: string | null = null; ;) {
    const r = await call("GET", `/contacts?limit=100${after ? `&after=${encodeURIComponent(after)}` : ""}`);
    if (r.status !== 200) fail("list contacts", r);
    const page = (r.json?.data ?? []) as Array<{ id: string; email: string; unsubscribed: boolean }>;
    for (const c of page) contacts.push({ email: c.email.toLowerCase(), unsubscribed: c.unsubscribed === true });
    if (!r.json?.has_more || page.length === 0) return contacts;
    after = page.at(-1)!.id;
  }
}

/** Creates and sends a broadcast to every subscribed contact in the segment; returns its id. */
export async function sendBroadcast(issue: { name: string; subject: string; html: string; text: string }, language: DistributionLanguage = "zh"): Promise<string> {
  const segment = newsletterSegment(language);
  if (!segment) throw new ResendError("Distinct newsletter segment is not configured", null, false);
  const r = await call("POST", "/broadcasts", { segment_id: segment, from: newsletterFrom(), reply_to: newsletterReplyTo(), subject: issue.subject, html: issue.html, text: issue.text, name: issue.name, send: true });
  if (r.status !== 200 && r.status !== 201) fail("send broadcast", r);
  return String(r.json?.id ?? "");
}
