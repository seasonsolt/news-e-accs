// Signature V4 against the worked examples in the AWS S3 documentation ("Signature Calculations for the
// Authorization Header" and "Authenticating Requests: Using Query Parameters"), and the object store
// (lib/objects.ts) against a bucket of its own.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { config } from "@aihot/backend/config";
import { getObject, objectLink, ObjectStoreError, putObject } from "@aihot/backend/lib/objects";
import { presignV4, signV4 } from "@aihot/backend/lib/s3";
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
