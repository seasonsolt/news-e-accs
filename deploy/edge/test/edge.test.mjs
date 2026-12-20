// The Worker against a stub origin and an in-memory Cache API: every path reaches the news site with the
// edge secret, anonymous public responses are kept and restored with the origin's Cache-Control, and a
// session, a private path or an uncacheable response never enters the shared cache.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import worker from "../src/index.mjs";

const env = { NEWS_ORIGIN: "https://news.example", EDGE_SECRET: "s3cret" };
let seen;
let store;

beforeEach(() => {
  seen = [];
  store = new Map();
  globalThis.caches = {
    default: {
      match: async (req) => store.get(req.url)?.clone(),
      put: async (req, res) => void store.set(req.url, res),
    },
  };
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), init });
    const path = new URL(url).pathname;
    const cacheControl = path.startsWith("/private") ? "private, no-store" : "public, max-age=0, s-maxage=300";
    return new Response(`body of ${path}`, { headers: { "cache-control": cacheControl } });
  };
});

async function get(path, headers = {}, method = "GET") {
  const waits = [];
  const res = await worker.fetch(new Request(`https://e-acc.ai${path}`, { method, headers }), env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  return res;
}

test("every path goes to the news site with the secret, the visitor's address and no redirect following", async () => {
  for (const path of ["/pricing?x=1", "/timeline", "/api/v1/items", "/sitemap.xml", "/zh/pricing"]) {
    await get(path, { "cf-connecting-ip": "203.0.113.9" });
    const last = seen.at(-1);
    assert.equal(last.url, `https://news.example${path}`);
    assert.equal(last.init.headers.get("x-eacc-edge"), "s3cret");
    assert.equal(last.init.headers.get("x-eacc-client-ip"), "203.0.113.9");
    assert.equal(last.init.headers.get("x-forwarded-host"), "e-acc.ai");
    assert.equal(last.init.redirect, "manual");
  }
});

test("the visitor's country goes to the news site for its reader counts", async () => {
  const request = new Request("https://e-acc.ai/api/site/analytics", { method: "POST", body: "{}" });
  Object.defineProperty(request, "cf", { value: { country: "JP" } });
  await worker.fetch(request, env, { waitUntil: () => {} });
  assert.equal(seen.at(-1).init.headers.get("x-eacc-country"), "JP");
  await get("/");
  assert.equal(seen.at(-1).init.headers.get("x-eacc-country"), "", "a request without Cloudflare's details names none");
});

test("a public page is cached once and served from the edge with the origin's Cache-Control", async () => {
  const miss = await get("/pricing");
  assert.equal(miss.headers.get("x-eacc-edge-cache"), "MISS");
  const hit = await get("/pricing");
  assert.equal(hit.headers.get("x-eacc-edge-cache"), "HIT");
  assert.equal(hit.headers.get("cache-control"), "public, max-age=0, s-maxage=300");
  assert.equal(hit.headers.get("x-eacc-origin-cache-control"), null);
  assert.equal(await hit.text(), "body of /pricing");
  assert.equal(seen.length, 1);
});

test("sessions, private paths, HEAD misses and uncacheable responses stay out of the cache", async () => {
  await get("/pricing", { cookie: "theme=dark; aihot_admin=1" });
  await get("/admin/sources");
  await get("/private-page");
  const head = await get("/leaderboard", {}, "HEAD");
  assert.equal(await head.text(), "");
  assert.equal(store.size, 0);
});

test("Router data shares one entry whatever its _routes parameter", async () => {
  await get("/pricing.data?_routes=a,b&lang=en");
  const hit = await get("/pricing.data?lang=en&_routes=c");
  assert.equal(hit.headers.get("x-eacc-edge-cache"), "HIT");
  assert.deepEqual([...store.keys()].sort(), [
    "https://e-acc.ai/.well-known/eacc-stale/pricing.data?lang=en",
    "https://e-acc.ai/pricing.data?lang=en",
  ]);
});

test("a scene file is read from R2's scenes/ prefix, kept for good, and never reaches the news site", async () => {
  const reads = [];
  const bucket = {
    get: async (key) => {
      reads.push(key);
      return /scenes\/workshop\/(?:wood-color\.0123456789\.webp|boulder\.0123456789\.glb|dawn\.0123456789\.hdr)$/.test(key)
        ? { body: "webp bytes", size: 10, httpEtag: '"e1"' }
        : null;
    },
  };
  const scenes = { ...env, MEDIA: bucket };
  const fetchScene = async (path, headers = {}, method = "GET") => {
    const waits = [];
    const res = await worker.fetch(new Request(`https://e-acc.ai${path}`, { method, headers }), scenes, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
    return res;
  };

  const miss = await fetchScene("/media/scenes/workshop/wood-color.0123456789.webp");
  assert.equal(miss.status, 200);
  assert.equal(miss.headers.get("content-type"), "image/webp");
  assert.equal(miss.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal(miss.headers.get("x-eacc-edge-cache"), "MISS");
  assert.equal(await miss.text(), "webp bytes");
  assert.ok(store.has("https://e-acc.ai/media/scenes/workshop/wood-color.0123456789.webp"), "existing scene cache keys stay warm");
  const hit = await fetchScene("/media/scenes/workshop/wood-color.0123456789.webp");
  assert.equal(hit.headers.get("x-eacc-edge-cache"), "HIT");
  assert.equal(await hit.text(), "webp bytes");
  const unchanged = await fetchScene("/media/scenes/workshop/wood-color.0123456789.webp", { "if-none-match": '"e1"' });
  assert.equal(unchanged.status, 304);
  assert.deepEqual(reads, ["scenes/workshop/wood-color.0123456789.webp"]);

  for (const [name, type] of [["boulder.0123456789.glb", "model/gltf-binary"], ["dawn.0123456789.hdr", "application/octet-stream"]]) {
    const binary = await fetchScene(`/media/scenes/workshop/${name}`);
    assert.equal(binary.status, 200);
    assert.equal(binary.headers.get("content-type"), type);
    assert.equal(binary.headers.get("cache-control"), "public, max-age=31536000, immutable");
    const head = await fetchScene(`/media/scenes/workshop/${name}`, {}, "HEAD");
    assert.equal(head.status, 200); assert.equal(await head.text(), "");
  }

  const missing = await fetchScene("/media/scenes/workshop/stone-color.0123456789.webp");
  assert.equal(missing.status, 404);
  assert.equal(seen.length, 0);

  // Anything else under /media, including the bucket's private prefixes, goes to the news site as before.
  for (const path of ["/media/wallpapers/a.webp", "/media/scenes/../wallpapers/a.0123456789.webp", "/media/scenes/workshop/a.webp", "/media/scenes/Workshop/a.0123456789.webp"]) {
    await fetchScene(path);
  }
  assert.equal(reads.length, 4);
  assert.equal(seen.length, 4);
});

test("daily artwork uses flat R2 keys, correct image MIME types and an isolated immutable cache", async () => {
  const reads = [];
  const media = { ...env, MEDIA: { get: async key => {
    reads.push(key);
    return key.includes("missing") ? null : { body: `bytes:${key}`, size: `bytes:${key}`.length, httpEtag: '"daily-etag"' };
  } } };
  const fetchArt = async (path, method = "GET", headers = {}) => {
    const waits = [];
    const response = await worker.fetch(new Request(`https://e-acc.ai${path}`, { method, headers }), media, { waitUntil: promise => waits.push(promise) });
    await Promise.all(waits);
    return response;
  };
  // A response left under the old public URL must not replace the R2 object.
  store.set("https://e-acc.ai/media/art/daily-editions/paper-cosmos-800.webp", new Response("old origin response"));
  for (const [name, type] of [["paper-cosmos-800.webp", "image/webp"], ["paper-cosmos-1600.webp", "image/webp"], ["paper-cosmos-3840.webp", "image/webp"], ["paper-cosmos-mail.jpg", "image/jpeg"], ["paper-cosmos-mail-v2.jpg", "image/jpeg"]]) {
    const response = await fetchArt(`/media/art/daily-editions/${name}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), type);
    assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(response.headers.get("x-eacc-edge-cache"), "MISS");
    assert.equal(await response.text(), `bytes:daily-editions/${name}`);
    const hit = await fetchArt(`/media/art/daily-editions/${name}?preview=1`);
    assert.equal(hit.headers.get("x-eacc-edge-cache"), "HIT");
    const head = await fetchArt(`/media/art/daily-editions/${name}`, "HEAD");
    assert.equal(head.headers.get("content-type"), type);
    assert.equal(await head.text(), "");
    const unchanged = await fetchArt(`/media/art/daily-editions/${name}`, "GET", { "if-none-match": '"daily-etag"' });
    assert.equal(unchanged.status, 304);
  }
  assert.equal(reads.length, 5);
  assert.equal(seen.length, 0);
  const count = store.size;
  const headMiss = await fetchArt("/media/art/daily-editions/fresh-800.webp", "HEAD");
  assert.equal(headMiss.status, 200);
  assert.equal(await headMiss.text(), "");
  assert.equal(store.size, count, "a HEAD miss cannot populate a GET entry");
  const missing = await fetchArt("/media/art/daily-editions/missing-800.webp");
  assert.equal(missing.status, 404);
  assert.equal(store.size, count, "an R2 miss cannot cache an origin error in the asset namespace");
  assert.equal(seen.length, 0);

  const readCount = reads.length;
  for (const path of [
    "/media/daily-art-sources/paper-cosmos.png", "/media/art/daily-editions/paper-cosmos.png",
    "/media/art/daily-editions/paper-cosmos-400.webp", "/media/art/daily-editions/nested/paper-cosmos-800.webp",
    "/media/art/daily-editions/Paper-cosmos-800.webp", "/media/.r2/daily-editions/paper-cosmos-800.webp",
  ]) {
    const response = await fetchArt(path);
    assert.equal(await response.text(), `body of ${path}`);
  }
  assert.equal(reads.length, readCount, "private and internal prefixes cannot read R2 through normal dispatch");
  assert.equal(store.size, count, "normal dispatch cannot poison the internal R2 cache");
  assert.equal(await (await fetchArt("/media/art/daily-editions/paper-cosmos-800.webp")).text(), "bytes:daily-editions/paper-cosmos-800.webp");
});

test("internal notify-email requires EDGE_SECRET, sends via NOTIFY_EMAIL binding, and never reaches origin", async () => {
  const sent = [];
  const notifyEnv = {
    ...env,
    NOTIFY_FROM: "notify@e-acc.ai",
    NOTIFY_TO: "owner@example.com",
    NOTIFY_EMAIL: {
      send: async (message) => {
        sent.push(message);
      },
    },
  };
  const call = (method, headers, body) =>
    worker.fetch(new Request("https://e-acc.ai/_internal/notify-email", { method, headers, body }), notifyEnv, { waitUntil: () => {} });

  // Unauthorized or non-POST requests get a plain 404 and never hit origin or NOTIFY_EMAIL.
  assert.equal((await call("GET", { "x-eacc-edge": "s3cret" })).status, 404);
  assert.equal((await call("POST", {}, JSON.stringify({ subject: "hi", text: "body" }))).status, 404);
  assert.equal((await call("POST", { "x-eacc-edge": "wrong!" }, JSON.stringify({ subject: "hi", text: "body" }))).status, 404);
  assert.equal(seen.length, 0);
  assert.equal(sent.length, 0);

  // Invalid payloads return 400.
  assert.equal((await call("POST", { "x-eacc-edge": "s3cret" }, "not-json")).status, 400);
  assert.equal((await call("POST", { "x-eacc-edge": "s3cret" }, JSON.stringify({ subject: "bad\r\nheader", text: "body" }))).status, 400);
  assert.equal((await call("POST", { "x-eacc-edge": "s3cret" }, JSON.stringify({ subject: "", text: "body" }))).status, 400);
  assert.equal(sent.length, 0);

  // Authorized valid POST sends via NOTIFY_EMAIL and returns 202 no-store.
  const ok = await call("POST", { "x-eacc-edge": "s3cret", "content-type": "application/json" }, JSON.stringify({ subject: "[e/acc] 新订阅确认", text: "邮箱: reader@example.com" }));
  assert.equal(ok.status, 202);
  assert.equal(ok.headers.get("cache-control"), "no-store");
  assert.deepEqual(sent, [{ from: "notify@e-acc.ai", to: "owner@example.com", subject: "[e/acc] 新订阅确认", text: "邮箱: reader@example.com" }]);
  assert.equal(seen.length, 0);

  // Missing binding returns 503; send failure returns 502.
  const noBinding = await worker.fetch(new Request("https://e-acc.ai/_internal/notify-email", {
    method: "POST",
    headers: { "x-eacc-edge": "s3cret" },
    body: JSON.stringify({ subject: "hi", text: "body" }),
  }), env, { waitUntil: () => {} });
  assert.equal(noBinding.status, 503);

  const failed = await worker.fetch(new Request("https://e-acc.ai/_internal/notify-email", {
    method: "POST",
    headers: { "x-eacc-edge": "s3cret" },
    body: JSON.stringify({ subject: "hi", text: "body" }),
  }), { ...notifyEnv, NOTIFY_EMAIL: { send: async () => { throw new Error("routing down"); } } }, { waitUntil: () => {} });
  assert.equal(failed.status, 502);
});

test("stale fallback serves the last good public copy on origin 5xx or network error, never on 404", async () => {
  const miss = await get("/news");
  assert.equal(miss.status, 200);
  assert.equal(miss.headers.get("x-eacc-edge-cache"), "MISS");
  const fallback = store.get("https://e-acc.ai/.well-known/eacc-stale/news");
  assert.ok(fallback);
  assert.equal(fallback.headers.get("cache-control"), "public, max-age=0, s-maxage=3600");

  // Expire only the primary cache entry to simulate tunnel/origin outage after TTL elapses.
  store.delete("https://e-acc.ai/news");
  globalThis.fetch = async (url) => {
    seen.push({ url: String(url) });
    return new Response("tunnel down", { status: 530 });
  };
  const stale530 = await get("/news");
  assert.equal(stale530.status, 200);
  assert.equal(stale530.headers.get("x-eacc-edge-cache"), "STALE");
  assert.equal(stale530.headers.get("cache-control"), "public, max-age=0, must-revalidate");
  assert.equal(await stale530.text(), "body of /news");

  const staleHead = await get("/news", {}, "HEAD");
  assert.equal(staleHead.status, 200);
  assert.equal(staleHead.headers.get("x-eacc-edge-cache"), "STALE");
  assert.equal(staleHead.headers.get("cache-control"), "public, max-age=0, must-revalidate");
  assert.equal(await staleHead.text(), "");

  globalThis.fetch = async () => new Response("bad gateway", { status: 502 });
  const stale502 = await get("/news");
  assert.equal(stale502.status, 200);
  assert.equal(stale502.headers.get("x-eacc-edge-cache"), "STALE");
  assert.equal(await stale502.text(), "body of /news");

  globalThis.fetch = async () => { throw new TypeError("network error"); };
  const staleErr = await get("/news");
  assert.equal(staleErr.status, 200);
  assert.equal(staleErr.headers.get("x-eacc-edge-cache"), "STALE");
  assert.equal(staleErr.headers.get("cache-control"), "public, max-age=0, must-revalidate");
  assert.equal(await staleErr.text(), "body of /news");

  globalThis.fetch = async () => new Response("not found", { status: 404 });
  const notFound = await get("/news");
  assert.equal(notFound.status, 404);
  assert.equal(notFound.headers.get("x-eacc-edge-cache"), "MISS");
  assert.equal(await notFound.text(), "not found");
});

test("cold miss on origin 503 or network error returns the failure without stale headers", async () => {
  globalThis.fetch = async () => new Response("unavailable", { status: 503 });
  const res503 = await get("/cold-503");
  assert.equal(res503.status, 503);
  assert.equal(res503.headers.get("x-eacc-edge-cache"), "MISS");
  assert.equal(await res503.text(), "unavailable");

  globalThis.fetch = async () => { throw new TypeError("connect failed"); };
  const resErr = await get("/cold-err");
  assert.equal(resErr.status, 502);
  assert.equal(resErr.headers.get("cache-control"), "no-store");
  assert.equal(resErr.headers.get("x-eacc-edge-cache"), "MISS");
});

test("direct requests to the internal stale namespace bypass edge caching", async () => {
  await get("/pricing");
  assert.ok(store.has("https://e-acc.ai/.well-known/eacc-stale/pricing"));
  const beforeSize = store.size;
  const direct = await get("/.well-known/eacc-stale/pricing");
  assert.equal(direct.headers.get("x-eacc-edge-cache"), null);
  assert.equal(await direct.text(), "body of /.well-known/eacc-stale/pricing");
  assert.equal(store.size, beforeSize);
});
