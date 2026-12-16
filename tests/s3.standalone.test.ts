// Signature V4 against the worked examples in the AWS S3 documentation ("Signature Calculations for the
// Authorization Header" and "Authenticating Requests: Using Query Parameters"), the object store
// (lib/objects.ts) against a bucket of its own, and file uploads (lib/s3-upload.ts) against a local S3 that
// assembles parts and can fail any request: a 500, a dropped connection, a 200 reporting an error, a lost answer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { config } from "@aihot/backend/config";
import { getObject, objectLink, ObjectStoreError, putObject } from "@aihot/backend/lib/objects";
import { presignV4, rfc3986, signV4 } from "@aihot/backend/lib/s3";
import { uploadFile, type UploadOptions } from "@aihot/backend/lib/s3-upload";
import { fileURLToPath } from "node:url";
import { DAILY_ART_THEMES, dailyArtMail } from "@aihot/site/daily-art";

const example = { region: "us-east-1", accessKey: "AKIAIOSFODNN7EXAMPLE", secretKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", now: new Date("2013-05-24T00:00:00Z") };
const url = () => new URL("https://examplebucket.s3.amazonaws.com/test.txt");

test("header signature matches the AWS GET example", () => {
  const headers = signV4({ ...example, method: "GET", url: url(), payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", headers: { Range: "bytes=0-9" } });
  assert.equal(headers.authorization, "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
});

test("presigned URL matches the AWS query-string example", () => {
  const signed = presignV4({ ...example, url: url(), expires: 86400 });
  assert.equal(signed.searchParams.get("X-Amz-Signature"), "aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404");
  assert.equal(signed.searchParams.get("X-Amz-Credential"), "AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request");
});

test("objects round-trip through a bucket, and through uploads/ without one", async () => {
  const stored = new Map<string, Buffer>();
  const seen: Array<{ method: string; url: string; authorization: string; type: string | undefined }> = [];
  let failPut = false;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      seen.push({ method: req.method!, url: req.url!, authorization: String(req.headers.authorization), type: req.headers["content-type"] });
      if (req.method === "PUT" && req.headers["if-none-match"] === "*" && stored.has(req.url!)) { res.writeHead(412).end(); return; }
      if (req.method === "PUT" && !failPut) { stored.set(req.url!, Buffer.concat(chunks)); res.writeHead(200).end(); return; }
      const body = req.method === "GET" ? stored.get(req.url!) : undefined;
      if (body) res.writeHead(200).end(body);
      else res.writeHead(req.method === "PUT" ? 500 : 404).end("<Error/>");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const dataDir = config.dataDir;
  config.dataDir = await mkdtemp(path.join(tmpdir(), "objects-"));
  const bytes = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01]);
  try {
    await putObject("essays/abc.jpg", bytes, "image/jpeg");
    assert.deepEqual(await readFile(path.join(config.dataDir, "uploads", "essays", "abc.jpg")), bytes);
    assert.deepEqual(await getObject("essays/abc.jpg"), bytes);
    await assert.rejects(putObject("essays/abc.jpg", Buffer.from("replacement"), "image/jpeg", { ifAbsent: true }), ObjectStoreError);
    assert.deepEqual(await getObject("essays/abc.jpg"), bytes);
    assert.equal(await getObject("essays/missing.jpg"), null);
    assert.throws(() => objectLink("essays/abc.jpg", "abc.jpg", 300), /not configured/);

    Object.assign(process.env, { OBJECT_STORE_ENDPOINT: `${endpoint}/`, OBJECT_STORE_BUCKET: "e-acc", OBJECT_STORE_ACCESS_KEY_ID: "test-access", OBJECT_STORE_SECRET_ACCESS_KEY: "test-secret" });
    await putObject("wechat-illustrations/def.jpg", bytes, "image/jpeg");
    assert.deepEqual(await getObject("wechat-illustrations/def.jpg"), bytes);
    assert.equal(await getObject("wechat-illustrations/missing.jpg"), null);
    assert.deepEqual(seen.slice(0, 2).map((s) => [s.method, s.url, s.type]), [["PUT", "/e-acc/wechat-illustrations/def.jpg", "image/jpeg"], ["GET", "/e-acc/wechat-illustrations/def.jpg", undefined]]);
    assert.ok(seen.every((s) => s.authorization.startsWith("AWS4-HMAC-SHA256 Credential=test-access/") && s.authorization.includes("/auto/s3/aws4_request")));
    const link = new URL(objectLink("wallpapers/x.jpg", "x.jpg", 300));
    assert.equal(`${link.origin}${link.pathname}`, `${endpoint}/e-acc/wallpapers/x.jpg`);
    assert.equal(link.searchParams.get("X-Amz-Expires"), "300");
    await putObject("daily-editions/a-800.webp", bytes, "image/webp", { ifAbsent: true });
    assert.match(seen.at(-1)!.authorization, /if-none-match/);
    await assert.rejects(putObject("daily-editions/a-800.webp", Buffer.from("replacement"), "image/webp", { ifAbsent: true }), /412/);
    assert.deepEqual(await getObject("daily-editions/a-800.webp"), bytes);

    failPut = true;
    await assert.rejects(putObject("essays/ghi.jpg", bytes, "image/jpeg"), (error) => error instanceof ObjectStoreError && /500/.test(error.message));
    for (const key of ["../etc/passwd", "essays/../x.jpg", "essays/.hidden", "essays", "Essays/a.jpg", "essays/a/b.jpg"]) {
      await assert.rejects(getObject(key), /invalid object key/, key);
    }
  } finally {
    for (const k of ["OBJECT_STORE_ENDPOINT", "OBJECT_STORE_BUCKET", "OBJECT_STORE_ACCESS_KEY_ID", "OBJECT_STORE_SECRET_ACCESS_KEY"]) delete process.env[k];
    await rm(config.dataDir, { recursive: true, force: true });
    config.dataDir = dataDir;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

for (const id of [DAILY_ART_THEMES[0]!.id, "aurora-sounding"]) test(`daily artwork publisher stages five immutable objects for ${id}, verifies bytes and refuses collisions or local fallback`, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "daily-art-publish-"));
  const mailPath = dailyArtMail(DAILY_ART_THEMES.find(theme => theme.id === id)!);
  const locations = [
    [`daily-editions/${id}-800.webp`, `apps/web/public/media/art/daily-editions/${id}-800.webp`, "image/webp"],
    [`daily-editions/${id}-1600.webp`, `apps/web/public/media/art/daily-editions/${id}-1600.webp`, "image/webp"],
    [`daily-editions/${id}-3840.webp`, `apps/web/public/media/art/daily-editions/${id}-3840.webp`, "image/webp"],
    [mailPath.replace(/^\/media\/art\//, ""), `apps/web/public${mailPath}`, "image/jpeg"],
    [`daily-art-sources/${id}.png`, `tools/art/daily-editions/originals/${id}.png`, "image/png"],
  ] as const;
  const objects = new Map<string, Buffer>();
  const writes: Array<{ key: string; condition: string | undefined; contentType: string | undefined }> = [];
  let corruptReadback = false;
  const server = http.createServer(async (req, res) => {
    const key = req.url!.replace(/^\/e-acc\//, "");
    if (req.method === "PUT") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      if (objects.has(key) && req.headers["if-none-match"] === "*") { res.writeHead(412).end(); return; }
      writes.push({ key, condition: req.headers["if-none-match"] as string | undefined, contentType: req.headers["content-type"] });
      objects.set(key, Buffer.concat(chunks));
      res.writeHead(200).end();
      return;
    }
    const bytes = objects.get(key);
    if (!bytes) { res.writeHead(404).end(); return; }
    res.writeHead(200).end(corruptReadback ? Buffer.from("corrupt") : bytes);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const env = {
    ...process.env, AIHOT_CREDENTIALS_DIR: "",
    OBJECT_STORE_ENDPOINT: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    OBJECT_STORE_BUCKET: "e-acc", OBJECT_STORE_ACCESS_KEY_ID: "test-access", OBJECT_STORE_SECRET_ACCESS_KEY: "test-secret",
  };
  const tool = fileURLToPath(new URL("../tools/art/daily-editions/publish-r2.ts", import.meta.url));
  const run = (args: string[], overrides: NodeJS.ProcessEnv = {}, selection: string | null = id) => new Promise<{ failed: boolean; output: string }>(resolve => {
    execFile(process.execPath, [tool, "--root", root, ...(selection ? ["--some", selection] : []), ...args], { env: { ...env, ...overrides } }, (error, stdout, stderr) => {
      resolve({ failed: !!error, output: stdout + stderr });
    });
  });
  try {
    const defaults = await run([], {}, null);
    assert.equal(defaults.failed, false, defaults.output);
    assert.equal(JSON.parse(defaults.output.trim().split("\n").at(-1)!).assets, DAILY_ART_THEMES.length * locations.length);
    assert.match(defaults.output, /missing-local apps\/web\/public\/media\/art\/daily-editions\/aurora-sounding-800\.webp/);
    const missing = await run([]);
    assert.equal(missing.failed, false, missing.output);
    assert.match(missing.output, /"missingLocal":5/);
    assert.equal(writes.length, 0);
    const missingApply = await run(["--apply"]);
    assert.equal(missingApply.failed, true);
    assert.match(missingApply.output, /Missing local assets/);
    for (const [key, file] of locations) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), Buffer.from(`fixture:${key}`));
    }
    const planned = await run([]);
    assert.equal(planned.failed, false, planned.output);
    assert.match(planned.output, /"missingRemote":5/);
    assert.equal(writes.length, 0);
    const concurrent = await Promise.all([run(["--apply"]), run(["--apply"])]);
    for (const result of concurrent) {
      assert.equal(result.failed, false, result.output);
      assert.match(result.output, /"verified":5/);
    }
    assert.equal(writes.length, 5);
    assert.deepEqual(writes.map(write => [write.key, write.condition, write.contentType]), locations.map(([key, , type]) => [key, "*", type]));
    for (const [key, file] of locations) assert.deepEqual(objects.get(key), await readFile(path.join(root, file)));
    objects.delete(locations[2][0]);
    const enhanced = await run(["--apply"]);
    assert.equal(enhanced.failed, false, enhanced.output);
    assert.match(enhanced.output, /"verified":5/);
    assert.equal(writes.length, 6, "adding 4K to the four published objects creates only one new key");
    assert.equal(writes.at(-1)!.key, locations[2][0]);
    const again = await run(["--apply"]);
    assert.equal(again.failed, false, again.output);
    assert.equal(writes.length, 6, "identical objects are read back without rewriting");

    objects.delete(locations[0][0]);
    objects.set(locations[4][0], Buffer.from("different original"));
    const collision = await run(["--apply"]);
    assert.equal(collision.failed, true);
    assert.match(collision.output, /Immutable collision/);
    assert.equal(writes.length, 6, "a late collision must stop the complete batch before an early missing key is written");
    objects.delete(locations[4][0]);
    corruptReadback = true;
    // Leave every key absent so corrupt data is first seen on the post-PUT GET.
    objects.clear();
    const corrupt = await run(["--apply"]);
    assert.equal(corrupt.failed, true);
    assert.match(corrupt.output, /Read-back does not match/);
    const guarded = await run(["--apply"], { OBJECT_STORE_ENDPOINT: "", OBJECT_STORE_BUCKET: "", OBJECT_STORE_ACCESS_KEY_ID: "", OBJECT_STORE_SECRET_ACCESS_KEY: "" });
    assert.equal(guarded.failed, true);
    assert.match(guarded.output, /requires a remote bucket/);
    assert.equal((await run(["--some", "unknown-theme"])).failed, true);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

// File uploads. The local S3 keeps what each request carried and checks it as S3 would: the body's SHA-256 is the
// one signed, the signature covers what arrived, and a completion lists the parts in order with their ETags. Its
// upload IDs need escaping, and the query must arrive as it was signed: read with `+` as a plus (as curl's SigV4
// does) or as a space, `%7E` as itself or as `~`, it still has one meaning.
type Fault = number | "drop" | "lose" | "error200" | { status: number; body: string };
interface Hit { kind: "create" | "part" | "complete" | "put" | "head" | "delete"; part?: number; attempt: number; at: number; signature: string }
const credentials = { region: "test-region", accessKey: "test-upload-access-key", secretKey: "test-upload-secret-key" };
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function s3(fault: (hit: Hit) => Fault | undefined = () => undefined, partDelayMs = 0) {
  const objects = new Map<string, Buffer>();
  const uploads = new Map<string, { key: string; parts: Map<number, { body: Buffer; etag: string }> }>();
  const hits: Hit[] = [];
  const problems: string[] = [];
  const completions: Array<Array<[number, string]>> = [];
  const counts = new Map<string, number>();
  let inFlight = 0;
  let maxInFlight = 0;
  let ids = 0;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, `http://${req.headers.host}`);
    const key = url.pathname.replace(/^\/bucket\//, "");
    const q = url.searchParams;
    const kinds: Record<string, Hit["kind"]> = { POST: q.has("uploads") ? "create" : "complete", PUT: q.has("partNumber") ? "part" : "put", HEAD: "head", DELETE: "delete" };
    const kind = kinds[req.method!]!;
    const part = kind === "part" ? Number(q.get("partNumber")) : undefined;
    const attempt = (counts.get(`${kind}:${key}:${part}`) ?? 0) + 1;
    counts.set(`${kind}:${key}:${part}`, attempt);
    const auth = String(req.headers.authorization);
    const hit: Hit = { kind, part, attempt, at: performance.now(), signature: /Signature=([0-9a-f]{64})$/.exec(auth)?.[1] ?? "" };
    hits.push(hit);
    if (kind === "part") {
      maxInFlight = Math.max(maxInFlight, ++inFlight);
      res.on("close", () => inFlight--);
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    // What arrived is what was signed: the body's hash, the path and query as sent, the signed headers' values.
    if (req.headers["x-amz-content-sha256"] !== sha(body)) problems.push(`${kind}: x-amz-content-sha256 is not the body's`);
    const signed = /^AWS4-HMAC-SHA256 Credential=[^/]+\/\d{8}\/test-region\/s3\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=[0-9a-f]{64}$/.exec(auth);
    const amzDate = String(req.headers["x-amz-date"]).replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z");
    const expected = signed && signV4({ ...credentials, method: req.method!, url, payloadHash: String(req.headers["x-amz-content-sha256"]), now: new Date(amzDate),
      headers: Object.fromEntries(signed[1]!.split(";").filter((name) => !["host", "x-amz-content-sha256", "x-amz-date"].includes(name)).map((name) => [name, String(req.headers[name])])) }).authorization;
    if (expected !== auth) problems.push(`${kind}: the signature does not cover the request as it arrived`);
    const sent = req.url!.includes("?") ? req.url!.slice(req.url!.indexOf("?") + 1) : "";
    if (sent !== [...q.entries()].map(([name, value]) => `${rfc3986(name)}=${rfc3986(value)}`).sort().join("&")) problems.push(`${kind}: the query ${sent} is not written as signed`);
    if (kind === "part" && partDelayMs) await new Promise((resolve) => setTimeout(resolve, partDelayMs));
    const injected = fault(hit);
    if (injected === "drop") return void req.socket.destroy();
    const error = (status: number, code: string, message: string) => ({ status, headers: { "content-type": "application/xml" },
      // As AWS's SignatureDoesNotMatch does, the answer quotes the request.
      body: `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${message}</Message><AWSAccessKeyId>${credentials.accessKey}</AWSAccessKeyId><SignatureProvided>${hit.signature}</SignatureProvided></Error>` });
    let reply: { status: number; headers?: Record<string, string>; body?: string };
    if (typeof injected === "number") reply = error(injected, injected === 403 ? "AccessDenied" : "InternalError", injected === 403 ? "Access Denied" : "We encountered an internal error. Please try again.");
    else if (typeof injected === "object") reply = injected;
    else if (injected === "error200") reply = { ...error(200, "InternalError", "We encountered an internal error. Please try again."), status: 200 };
    else {
      const upload = uploads.get(q.get("uploadId") ?? "");
      if (kind === "create") {
        const id = `up+/~* ${++ids}=`;
        uploads.set(id, { key, parts: new Map() });
        reply = { status: 200, body: `<InitiateMultipartUploadResult><Key>${key}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>` };
      } else if ((kind === "part" || kind === "complete" || kind === "delete") && !upload) {
        reply = error(404, "NoSuchUpload", "The specified multipart upload does not exist.");
      } else if (kind === "part") {
        const etag = `"${createHash("md5").update(body).digest("hex")}"`;
        upload!.parts.set(part!, { body, etag });
        reply = { status: 200, headers: { etag } };
      } else if (kind === "complete") {
        const listed = [...body.toString().matchAll(/<Part><PartNumber>(\d+)<\/PartNumber><ETag>([^<]+)<\/ETag><\/Part>/g)].map(([, n, etag]) => [Number(n), etag!] as [number, string]);
        completions.push(listed);
        const known = listed.every(([n, etag], i) => n === i + 1 && upload!.parts.get(n)?.etag === etag) && listed.length === upload!.parts.size;
        if (!known) reply = error(400, "InvalidPart", "One or more of the specified parts could not be found.");
        else {
          objects.set(key, Buffer.concat(listed.map(([n]) => upload!.parts.get(n)!.body)));
          uploads.delete(q.get("uploadId")!);
          reply = { status: 200, body: `<CompleteMultipartUploadResult><Key>${key}</Key><ETag>"assembled"</ETag></CompleteMultipartUploadResult>` };
        }
      } else if (kind === "delete") {
        uploads.delete(q.get("uploadId")!);
        reply = { status: 204 };
      } else if (kind === "head") {
        const object = objects.get(key);
        reply = object ? { status: 200, headers: { "content-length": String(object.length) } } : { status: 404 };
      } else {
        objects.set(key, body);
        reply = { status: 200 };
      }
    }
    // The request took effect, but its answer never arrives.
    if (injected === "lose") return void req.socket.destroy();
    res.writeHead(reply.status, reply.headers).end(reply.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    target: { ...credentials, endpoint: `http://127.0.0.1:${(server.address() as { port: number }).port}/bucket` },
    objects, uploads, hits, problems, completions, maxInFlight: () => maxInFlight,
    of: (kind: Hit["kind"], part?: number) => hits.filter((hit) => hit.kind === kind && (part === undefined || hit.part === part)).length,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

async function fixture(bytes: number) {
  const dir = await mkdtemp(path.join(tmpdir(), "s3-upload-"));
  const file = path.join(dir, "backup.bin");
  const data = randomBytes(bytes);
  await writeFile(file, data);
  return { file, data, sha256: sha(data), size: bytes, remove: () => rm(dir, { recursive: true, force: true }) };
}

const MIB = 1024 * 1024;
const quick: UploadOptions = { partBytes: 64 * 1024, waitsMs: [1, 1, 1, 1] };

test("a file larger than a part goes up in parts, in order, and is assembled byte for byte", async () => {
  const store = await s3();
  const f = await fixture(20 * MIB + 12_345);
  try {
    await uploadFile(store.target, "daily/news-db-202612160410.dump", f.file, f.sha256, f.size);
    assert.equal(sha(store.objects.get("daily/news-db-202612160410.dump")!), f.sha256);
    assert.deepEqual([store.of("create"), store.of("part"), store.of("complete"), store.of("put"), store.of("head"), store.of("delete")], [1, 3, 1, 0, 0, 0]);
    assert.deepEqual(store.completions[0]!.map(([n]) => n), [1, 2, 3]);
    assert.deepEqual(store.problems, []);
    assert.equal(store.uploads.size, 0);
  } finally { await store.close(); await f.remove(); }
});

test("a file no larger than a part is one PUT, tried again after a passing 500", async () => {
  const store = await s3((hit) => (hit.kind === "put" && hit.attempt === 1 ? 500 : undefined));
  const f = await fixture(8 * MIB);
  try {
    await uploadFile(store.target, "daily/small.dump", f.file, f.sha256, f.size, { waitsMs: [1] });
    assert.deepEqual(store.objects.get("daily/small.dump"), f.data);
    assert.deepEqual([store.of("put"), store.of("create"), store.of("part")], [2, 0, 0]);
    assert.deepEqual(store.problems, []);
  } finally { await store.close(); await f.remove(); }
});

test("a part answered 500 and then cut off is sent again alone; every other part once", async () => {
  const store = await s3((hit) => (hit.kind === "part" && hit.part === 3 ? ({ 1: 500, 2: "drop" } as const)[hit.attempt as 1 | 2] : undefined));
  const f = await fixture(6 * 64 * 1024 + 1);
  try {
    await uploadFile(store.target, "daily/retried.dump", f.file, f.sha256, f.size, quick);
    assert.deepEqual(store.objects.get("daily/retried.dump"), f.data);
    assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map((n) => store.of("part", n)), [1, 1, 3, 1, 1, 1, 1]);
    assert.deepEqual([store.of("create"), store.of("complete"), store.of("delete")], [1, 1, 0]);
    assert.deepEqual(store.problems, []);
  } finally { await store.close(); await f.remove(); }
});

test("a part that keeps failing ends the upload after its attempts, abandons it, and says what failed without credentials", async () => {
  for (const failure of [500, { status: 503, body: "Service Unavailable" } as const]) {
    const store = await s3((hit) => {
      if (hit.kind !== "part" || hit.part !== 2) return undefined;
      // A proxy's page that repeats the request it could not pass on.
      return typeof failure === "number" ? failure : { ...failure, body: `${failure.body}: Authorization: AWS4-HMAC-SHA256 Credential=${credentials.accessKey}/x, Signature=${hit.signature}` };
    });
    const f = await fixture(4 * 64 * 1024);
    try {
      const error = await uploadFile(store.target, "daily/failing.dump", f.file, f.sha256, f.size, quick).then(() => null, (e: Error) => e);
      assert.ok(error, "the upload fails");
      assert.match(error.message, /daily\/failing\.dump/);
      assert.match(error.message, /part 2\/4/);
      assert.match(error.message, /5 attempts/);
      assert.match(error.message, typeof failure === "number" ? /HTTP 500 InternalError/ : /HTTP 503 Service Unavailable/);
      for (const secret of [credentials.accessKey, credentials.secretKey, ...store.hits.map((hit) => hit.signature)]) assert.ok(!error.message.includes(secret), `the error repeats ${secret}`);
      assert.doesNotMatch(error.message, /[0-9a-f]{64}/);
      assert.equal(store.of("part", 2), 5);
      assert.ok([1, 3, 4].every((n) => store.of("part", n) <= 1), "the other parts are not sent again");
      assert.deepEqual([store.of("complete"), store.of("delete")], [0, 1]);
      assert.ok(store.hits.at(-1)!.kind === "delete", "abandoned once the other parts have stopped");
      assert.equal(store.uploads.size, 0);
    } finally { await store.close(); await f.remove(); }
  }
});

test("a refusal is not tried again", async () => {
  for (const [kind, size] of [["put", 1024], ["part", 3 * 64 * 1024]] as const) {
    const store = await s3((hit) => (hit.kind === kind ? 403 : undefined));
    const f = await fixture(size);
    try {
      await assert.rejects(uploadFile(store.target, "daily/refused.dump", f.file, f.sha256, f.size, quick), /failed after 1 attempt: HTTP 403 AccessDenied: Access Denied/);
      assert.ok(store.hits.filter((hit) => hit.kind === kind).every((hit) => hit.attempt === 1));
    } finally { await store.close(); await f.remove(); }
  }
});

test("a completion answered 200 with an error is tried again, and fails when it keeps answering so", async () => {
  for (const always of [false, true]) {
    const store = await s3((hit) => (hit.kind === "complete" && (always || hit.attempt === 1) ? "error200" : undefined));
    const f = await fixture(3 * 64 * 1024 + 7);
    try {
      const done = uploadFile(store.target, "daily/completing.dump", f.file, f.sha256, f.size, quick);
      if (always) {
        await assert.rejects(done, /completing 4 parts\) failed after 5 attempts: HTTP 200 with an error: InternalError/);
        assert.equal(store.of("complete"), 5);
        assert.equal(store.objects.has("daily/completing.dump"), false);
        assert.equal(store.of("delete"), 1);
      } else {
        await done;
        assert.equal(store.of("complete"), 2);
        assert.deepEqual(store.objects.get("daily/completing.dump"), f.data);
      }
    } finally { await store.close(); await f.remove(); }
  }
});

test("a completion whose answer was lost counts once the object is there with the file's size", async () => {
  for (const after of ["kept", "missing", "other size"] as const) {
    const store = await s3((hit) => {
      if (hit.kind === "complete" && hit.attempt === 1) return "lose";
      if (hit.kind === "head" && after !== "kept") {
        if (after === "missing") store.objects.clear();
        else store.objects.set("daily/lost.dump", Buffer.alloc(5));
      }
      return undefined;
    });
    const f = await fixture(3 * 64 * 1024);
    try {
      const done = uploadFile(store.target, "daily/lost.dump", f.file, f.sha256, f.size, quick);
      if (after === "kept") await done;
      else await assert.rejects(done, after === "missing" ? /object is not there/ : /has 5 bytes, not 196608/);
      assert.equal(store.of("complete"), 2);
      assert.equal(store.of("head"), 1);
    } finally { await store.close(); await f.remove(); }
  }
});

test("four parts are sent at once, and never more", async () => {
  const store = await s3(undefined, 100);
  const f = await fixture(12 * 64 * 1024);
  try {
    await uploadFile(store.target, "daily/parallel.dump", f.file, f.sha256, f.size, quick);
    assert.equal(store.maxInFlight(), 4);
    assert.deepEqual(store.objects.get("daily/parallel.dump"), f.data);
  } finally { await store.close(); await f.remove(); }
});

test("the overall limit ends the upload at once and nothing is sent after it", async () => {
  const store = await s3(undefined, 2_000);
  const f = await fixture(12 * 64 * 1024);
  try {
    const started = performance.now();
    await assert.rejects(uploadFile(store.target, "daily/late.dump", f.file, f.sha256, f.size, { ...quick, signal: AbortSignal.timeout(300) }), /stopped at the overall time limit, with 0 of 12 parts sent/);
    assert.ok(performance.now() - started < 1_500, "no waiting for the parts in flight");
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(store.hits.filter((hit) => hit.at > started + 350).map((hit) => hit.kind), []);
    assert.equal(store.of("part"), 4);
  } finally { await store.close(); await f.remove(); }
});

test("bytes that no longer match the file's SHA-256 are not completed", async () => {
  for (const size of [1024, 3 * 64 * 1024]) {
    const store = await s3();
    const f = await fixture(size);
    try {
      await assert.rejects(uploadFile(store.target, "daily/changed.dump", f.file, sha(Buffer.from("another file")), f.size, quick), /no longer matches its SHA-256/);
      assert.deepEqual([store.of("put"), store.of("complete")], [0, 0]);
      assert.equal(store.of("delete"), size > 64 * 1024 ? 1 : 0);
    } finally { await store.close(); await f.remove(); }
  }
});

// The worker stopping (lib/shutdown.ts): what is under way finishes, but a failure is reported at once rather than
// waited out. The signal is the process's own, so this runs in a process of its own.
test("once the worker is stopping an upload still completes, and a failed part is not waited out", async () => {
  const store = await s3((hit) => (hit.kind === "part" && hit.part === 2 && hit.attempt === 1 && store.objects.has("daily/finishing.dump") ? 500 : undefined), 200);
  const f = await fixture(4 * 64 * 1024);
  try {
    const output = await new Promise<string>((resolve, reject) => execFile(process.execPath, ["--input-type=module", "--eval", `
      const { shutdownSignal } = await import("@aihot/backend/lib/shutdown");
      const { uploadFile } = await import("@aihot/backend/lib/s3-upload");
      const [target, file, sha256, size] = JSON.parse(process.env.UPLOAD_TEST);
      setTimeout(() => shutdownSignal.abort(), 50);
      await uploadFile(target, "daily/finishing.dump", file, sha256, size, { partBytes: 65536 });
      const started = performance.now();
      const error = await uploadFile(target, "daily/failing.dump", file, sha256, size, { partBytes: 65536 }).then(() => null, (e) => e.message);
      console.log(JSON.stringify({ error, ms: performance.now() - started }));
    `], { cwd: path.resolve(import.meta.dirname, ".."), env: { ...process.env, UPLOAD_TEST: JSON.stringify([store.target, f.file, f.sha256, f.size]) } },
    (error, stdout, stderr) => (error ? reject(new Error(`${error.message}\n${stderr}`)) : resolve(stdout))));
    assert.deepEqual(store.objects.get("daily/finishing.dump"), f.data, "the parts in flight and the rest went up");
    const result = JSON.parse(output.trim().split("\n").at(-1)!);
    assert.match(result.error, /daily\/failing\.dump part 2\/4 failed after 1 attempt: HTTP 500 InternalError/);
    assert.ok(result.ms < 3_000, `not waited out (${result.ms} ms)`);
    assert.deepEqual(store.problems, []);
  } finally { await store.close(); await f.remove(); }
});
