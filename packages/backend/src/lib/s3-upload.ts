// Uploads a local file to an S3-compatible object store (the backups, operations/backup.ts). A file larger than one
// part goes up as a multipart upload: a few parts at a time, each retried on its own, so a dropped connection costs one
// part rather than the file. 2026-12: the origin's line gives each connection about 1 Mbps (four together about 4.7),
// a 200 MB dump took over half an hour in one PUT, and a broken connection or one 500 near its end lost all of it.
// Every request is signed with its own body's SHA-256; the parts are read in order and checked against the file's.
import { createHash } from "node:crypto";
import { open, type FileHandle } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { rfc3986, signV4 } from "./s3.ts";
import { shutdownSignal } from "./shutdown.ts";

export interface S3Target { endpoint: string; region: string; accessKey: string; secretKey: string }

export interface UploadOptions {
  /** Bytes per part (8 MiB); a file no larger is sent in one PUT. */
  partBytes?: number;
  /** Parts sent, and held in memory, at once (4). */
  concurrency?: number;
  /** The wait before each retry (5 s, 20 s, 1 min, 2 min): a request is tried once more than there are waits. */
  waitsMs?: readonly number[];
  /** One request's limit (10 minutes). */
  requestTimeoutMs?: number;
  /** The whole upload's limit: once it fires nothing more is sent or waited for. */
  signal?: AbortSignal;
}

const EMPTY_SHA256 = createHash("sha256").digest("hex");
/** An unfinished upload is deleted with this much patience; failing to is not what is reported. */
const ABANDON_TIMEOUT_MS = 30_000;
/** How much of an answer is read: S3's answers are short, and the rest is cancelled to release the connection. */
const ANSWER_BYTES = 64 * 1024;

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** An answer that means the request failed; `retry` when trying again can help. */
class Refused extends Error {
  readonly retry: boolean;
  constructor(message: string, retry: boolean) {
    super(message);
    this.retry = retry;
  }
}

/** Another part failed for good: this one stops without an error of its own. */
class Cancelled extends Error {}

interface Answer { status: number; headers: Headers; text: string }

const ok = (res: Answer) => res.status >= 200 && res.status < 300;

/** One element's text in an S3 XML answer. */
const xmlField = (text: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(text)?.[1]
  ?.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** S3 names the error in <Code> and <Message>; other bodies (a proxy's page) are shown as they start. */
function excerpt(text: string): string {
  const code = xmlField(text, "Code");
  if (code) return [code, xmlField(text, "Message")].filter(Boolean).join(": ").slice(0, 300);
  return text.replace(/\s+/g, " ").trim().slice(0, 200);
}

function refused(res: Answer): Refused {
  const body = excerpt(res.text);
  return new Refused(`HTTP ${res.status}${body ? ` ${body}` : ""}`, res.status === 408 || res.status === 429 || res.status >= 500);
}

/** What went wrong in one attempt, in words: the status and body, or the network error and its cause. */
function describe(error: unknown, timeoutMs: number): string {
  if (error instanceof Refused) return error.message;
  if (error instanceof Error && error.name === "TimeoutError") return `no answer within ${Math.round(timeoutMs / 1000)} s`;
  const message = error instanceof Error ? error.message : String(error);
  const cause = (error as { cause?: { code?: unknown; message?: unknown } } | null)?.cause;
  const detail = [cause?.code, cause?.message].filter((part) => typeof part === "string" && part).join(": ");
  return detail ? `${message} (${detail})` : message;
}

async function readAnswer(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (bytes < ANSWER_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      bytes += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readPart(handle: FileHandle, position: number, length: number): Promise<Uint8Array<ArrayBuffer>> {
  const part = new Uint8Array(length);
  for (let filled = 0; filled < length;) {
    const { bytesRead } = await handle.read(part, filled, length - filled, position + filled);
    if (bytesRead === 0) throw new Error(`the file ends at ${position + filled} bytes, before the ${position + length} expected`);
    filled += bytesRead;
  }
  return part;
}

/**
 * Sends `file` (`size` bytes, `sha256` its SHA-256 in hex) to `key` under the target's endpoint. Network errors,
 * timeouts, 408, 429 and 5xx are retried after options.waitsMs; another answer fails at once. Once the process is
 * stopping (lib/shutdown.ts) requests in flight finish and the upload goes on, but a failure is not waited out.
 * Errors name the key, the part and the attempts, never the credentials or signatures.
 */
export async function uploadFile(target: S3Target, key: string, file: string, sha256: string, size: number, options: UploadOptions = {}): Promise<void> {
  const partBytes = options.partBytes ?? 8 * 1024 * 1024;
  const upload = new Upload(target, key, size, options);
  const handle = await open(file, "r");
  try {
    if (size <= partBytes) await upload.single(handle, sha256);
    else await upload.multipart(handle, sha256, partBytes, Math.max(1, options.concurrency ?? 4));
  } finally {
    await handle.close();
  }
}

class Upload {
  readonly target: S3Target;
  readonly key: string;
  readonly size: number;
  readonly url: URL;
  readonly waits: readonly number[];
  readonly timeoutMs: number;
  readonly limit: AbortSignal | undefined;
  /** Stops the other parts once one has failed for good. */
  readonly cancel = new AbortController();
  parts = 0;
  sent = 0;

  constructor(target: S3Target, key: string, size: number, options: UploadOptions) {
    this.target = target;
    this.key = key;
    this.size = size;
    this.url = new URL(`${target.endpoint}/${key}`);
    this.waits = options.waitsMs ?? [5_000, 20_000, 60_000, 120_000];
    this.timeoutMs = options.requestTimeoutMs ?? 10 * 60_000;
    this.limit = options.signal;
  }

  async single(handle: FileHandle, sha256: string) {
    const body = await this.read(handle, 0, this.size);
    if (sha(body) !== sha256) throw new Error(`upload ${this.key}: the file no longer matches its SHA-256`);
    await this.retrying("", async () => {
      const res = await this.send("PUT", this.url, body, sha256, { "content-type": "application/octet-stream" });
      if (!ok(res)) throw refused(res);
    });
  }

  async multipart(handle: FileHandle, sha256: string, partBytes: number, concurrency: number) {
    this.parts = Math.ceil(this.size / partBytes);
    const uploadId = await this.retrying(" (starting a multipart upload)", async () => {
      const res = await this.send("POST", this.at({ uploads: "" }), null, EMPTY_SHA256, { "content-type": "application/octet-stream" });
      if (!ok(res)) throw refused(res);
      const id = xmlField(res.text, "UploadId");
      if (!id) throw new Refused(`HTTP ${res.status} without an UploadId: ${excerpt(res.text)}`, true);
      return id;
    });
    try {
      const etags = await this.sendParts(handle, uploadId, sha256, partBytes, concurrency);
      const xml = new TextEncoder().encode(`<CompleteMultipartUpload>${etags.map((etag, i) =>
        `<Part><PartNumber>${i + 1}</PartNumber><ETag>${etag.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</ETag></Part>`).join("")}</CompleteMultipartUpload>`);
      await this.retrying(` (completing ${this.parts} parts)`, async (attempt) => {
        const res = await this.send("POST", this.at({ uploadId }), xml, sha(xml), { "content-type": "application/xml" });
        // The upload is gone after an attempt whose answer was lost: that attempt may have made the object.
        if (res.status === 404 && attempt > 1 && xmlField(res.text, "Code") === "NoSuchUpload") return this.confirm();
        if (!ok(res)) throw refused(res);
        // S3 can answer 200 and report the failure in the body, which it sends while it works.
        if (/<Error[\s>]/.test(res.text)) throw new Refused(`HTTP ${res.status} with an error: ${excerpt(res.text)}`, true);
      });
    } catch (error) {
      // Past the overall limit nothing more is sent; the store's own expiry of unfinished uploads removes the parts.
      if (!this.limit?.aborted) await this.abandon(uploadId);
      throw error;
    }
  }

  /** The parts, `concurrency` at a time; their ETags in order. The first failure stops the others. */
  async sendParts(handle: FileHandle, uploadId: string, sha256: string, partBytes: number, concurrency: number): Promise<string[]> {
    const etags: string[] = [];
    const whole = createHash("sha256");
    let next = 1;
    let reading: Promise<unknown> = Promise.resolve();
    // One read at a time, in order, so the parts sent are hashed as the file.
    const take = () => {
      const turn = reading.then(async () => {
        this.check();
        if (next > this.parts) return null;
        const n = next++;
        const offset = (n - 1) * partBytes;
        const body = await this.read(handle, offset, Math.min(partBytes, this.size - offset));
        whole.update(body);
        return { n, body };
      });
      reading = turn.catch(() => {});
      return turn;
    };
    const failures: unknown[] = [];
    const worker = async () => {
      try {
        for (let part = await take(); part; part = await take()) {
          const { n, body } = part;
          const payload = sha(body);
          etags[n - 1] = await this.retrying(` part ${n}/${this.parts}`, async () => {
            const res = await this.send("PUT", this.at({ partNumber: String(n), uploadId }), body, payload, {});
            if (!ok(res)) throw refused(res);
            const etag = res.headers.get("etag");
            if (!etag) throw new Refused(`HTTP ${res.status} without an ETag`, true);
            return etag;
          });
          this.sent++;
        }
      } catch (error) {
        if (error instanceof Cancelled) return;
        failures.push(error);
        this.cancel.abort();
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, this.parts) }, worker));
    if (failures.length) throw failures[0];
    if (whole.digest("hex") !== sha256) throw new Error(`upload ${this.key}: the file changed while it was being sent (it no longer matches its SHA-256)`);
    return etags;
  }

  /** An earlier completion's answer was lost and the upload is gone: the object it made has the file's size. */
  async confirm() {
    const res = await this.send("HEAD", this.url, null, EMPTY_SHA256, {});
    if (res.status === 404) throw new Refused("the answer to an earlier attempt was lost, the upload is gone and the object is not there", false);
    if (!ok(res)) throw refused(res);
    const length = res.headers.get("content-length");
    if (Number(length) !== this.size) throw new Refused(`the answer to an earlier attempt was lost, and the object there has ${length ?? "an unknown number of"} bytes, not ${this.size}`, false);
  }

  /** Deletes an unfinished upload so its parts are not kept; a failure here is not the one reported. */
  async abandon(uploadId: string) {
    await this.send("DELETE", this.at({ uploadId }), null, EMPTY_SHA256, {}, ABANDON_TIMEOUT_MS, []).catch(() => {});
  }

  /** Tries a request until it succeeds, cannot succeed, has used its attempts, or the upload stops. */
  async retrying<T>(what: string, request: (attempt: number) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      this.check();
      try {
        return await request(attempt);
      } catch (error) {
        this.check();
        const wait = this.waits[attempt - 1];
        const retry = error instanceof Refused ? error.retry : true;
        if (!retry || wait === undefined || shutdownSignal.signal.aborted) throw this.failure(what, error, attempt);
        try {
          await sleep(wait, undefined, { signal: AbortSignal.any([this.cancel.signal, shutdownSignal.signal, ...(this.limit ? [this.limit] : [])]) });
        } catch {
          this.check();
          throw this.failure(what, error, attempt);
        }
      }
    }
  }

  /** Throws once the upload has to stop: its overall limit, or another part's failure. */
  check() {
    if (this.limit?.aborted) {
      throw new Error(`upload ${this.key} stopped at the overall time limit${this.parts ? `, with ${this.sent} of ${this.parts} parts sent` : ""}`);
    }
    if (this.cancel.signal.aborted) throw new Cancelled();
  }

  failure(what: string, error: unknown, attempts: number): Error {
    let message = `upload ${this.key}${what} failed after ${attempts} attempt${attempts === 1 ? "" : "s"}: ${describe(error, this.timeoutMs)}`;
    // An answer may quote the request (AWS's SignatureDoesNotMatch does): no credential or signature is repeated.
    for (const secret of [this.target.accessKey, this.target.secretKey]) if (secret) message = message.split(secret).join("[redacted]");
    return new Error(message.replace(/\b[0-9a-f]{64}\b/gi, "[redacted]"));
  }

  async read(handle: FileHandle, position: number, length: number) {
    try {
      return await readPart(handle, position, length);
    } catch (error) {
      throw new Error(`upload ${this.key}: reading the file failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** The object's URL with a query written as it is signed, so no reader of it decodes it otherwise (a `+`, a `~`). */
  at(query: Record<string, string>): URL {
    const url = new URL(this.url);
    url.search = Object.entries(query).map(([name, value]) => `${rfc3986(name)}=${rfc3986(value)}`).sort().join("&");
    return url;
  }

  /** One signed request and its answer, read so the connection is released. */
  async send(method: string, url: URL, body: Uint8Array<ArrayBuffer> | null, payloadHash: string, headers: Record<string, string>,
    timeoutMs = this.timeoutMs, stops: AbortSignal[] = [this.cancel.signal, ...(this.limit ? [this.limit] : [])]): Promise<Answer> {
    const signed = signV4({ method, url, region: this.target.region, accessKey: this.target.accessKey, secretKey: this.target.secretKey, payloadHash,
      headers: body ? { ...headers, "content-length": String(body.byteLength) } : headers });
    const res = await fetch(url, { method, headers: signed, body, redirect: "manual", signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...stops]) });
    return { status: res.status, headers: res.headers, text: await readAnswer(res) };
  }
}
