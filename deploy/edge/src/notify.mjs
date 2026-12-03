// Internal owner email notification endpoint on the edge Worker. Protected by EDGE_SECRET so only
// the origin server can invoke it; unauthorized callers receive a plain 404 and never reach origin.
const NOTIFY_PATH = "/_internal/notify-email";
const MAX_BODY_BYTES = 16 * 1024;
const MAX_SUBJECT_LEN = 200;
const MAX_TEXT_LEN = 8_000;
const NO_STORE = { "cache-control": "no-store" };

const encoder = new TextEncoder();

function secretMatches(given, expected) {
  if (typeof given !== "string" || typeof expected !== "string" || expected.length === 0) return false;
  const a = encoder.encode(given);
  const b = encoder.encode(expected);
  if (a.byteLength !== b.byteLength) return false;
  if (typeof crypto?.subtle?.timingSafeEqual === "function") return crypto.subtle.timingSafeEqual(a, b);
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...NO_STORE },
  });
}

function cleanText(value, maxLen, singleLine) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen) return null;
  if (singleLine && /[\r\n]/.test(trimmed)) return null;
  return trimmed;
}

/**
 * Handles `POST /_internal/notify-email` from the origin using the Worker's `send_email` binding.
 * Returns null for all other paths so normal request routing proceeds untouched.
 */
export async function handleNotifyEmail(request, env) {
  const url = new URL(request.url);
  if (url.pathname !== NOTIFY_PATH) return null;

  if (request.method !== "POST" || !secretMatches(request.headers.get("x-eacc-edge"), env.EDGE_SECRET)) {
    return new Response("Not found", { status: 404, headers: NO_STORE });
  }

  let raw;
  try {
    raw = await request.text();
  } catch {
    return json(400, { error: "invalid_body" });
  }
  if (encoder.encode(raw).byteLength > MAX_BODY_BYTES) return json(400, { error: "body_too_large" });

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return json(400, { error: "invalid_json" });
  }
  if (!payload || typeof payload !== "object") return json(400, { error: "invalid_json" });

  const subject = cleanText(payload.subject, MAX_SUBJECT_LEN, true);
  const text = cleanText(payload.text, MAX_TEXT_LEN, false);
  if (!subject || !text) return json(400, { error: "invalid_fields" });

  if (!env.NOTIFY_EMAIL || typeof env.NOTIFY_EMAIL.send !== "function") {
    return json(503, { error: "notify_email_unconfigured" });
  }

  const from = env.NOTIFY_FROM || "notify@e-acc.ai";
  const to = env.NOTIFY_TO || "seasonsolt@gmail.com";
  try {
    await env.NOTIFY_EMAIL.send({ from, to, subject, text });
  } catch (error) {
    return json(502, { error: "send_failed", detail: String(error).slice(0, 300) });
  }
  return json(202, { ok: true });
}
