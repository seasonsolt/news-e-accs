// Public R2 assets share one reader. Originals stay outside these exact public path patterns.
const SCENE_FILE = /^\/media\/scenes\/([a-z0-9-]+)\/([a-z0-9-]+\.[0-9a-f]{10}\.(?:webp|glb|hdr))$/;
const DAILY_ART_FILE = /^\/media\/art\/daily-editions\/([a-z0-9]+(?:-[a-z0-9]+)*-(?:800\.webp|1600\.webp|3840\.webp|mail(?:-v\d+)?\.jpg))$/;
const SITE = "https://e-acc.ai";
const TYPES = { webp: "image/webp", jpg: "image/jpeg", glb: "model/gltf-binary", hdr: "application/octet-stream" };

/** The R2 key a request asks for, or null for every other method or path. */
export function r2AssetKey(request) {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const pathname = new URL(request.url).pathname;
  const match = SCENE_FILE.exec(pathname);
  if (match) return `scenes/${match[1]}/${match[2]}`;
  const daily = DAILY_ART_FILE.exec(pathname);
  return daily ? `daily-editions/${daily[1]}` : null;
}

export async function serveR2Asset(request, key, env, ctx) {
  // Daily art moves away from the origin URL. /media/.r2/ cannot enter origin caching (cache.mjs).
  // Scenes retain their established keys and warm texture/mesh caches.
  const address = key.startsWith("daily-editions/") ? `${SITE}/media/.r2/${key}` : `${SITE}/media/${key}`;
  const cacheKey = new Request(address, { method: "GET" });
  const cache = caches.default;
  let response = await cache.match(cacheKey);
  const hit = Boolean(response);
  if (!response) {
    const object = await env.MEDIA.get(key);
    if (!object) return new Response("Not found", { status: 404, headers: { "cache-control": "public, max-age=60" } });
    response = new Response(object.body, {
      headers: {
        "content-type": TYPES[key.slice(key.lastIndexOf(".") + 1)],
        "content-length": String(object.size),
        "cache-control": "public, max-age=31536000, immutable",
        etag: object.httpEtag,
      },
    });
    if (request.method === "GET") ctx.waitUntil(cache.put(cacheKey, response.clone()));
  }
  if (request.headers.get("if-none-match") === response.headers.get("etag")) {
    return new Response(null, { status: 304, headers: { etag: response.headers.get("etag"), "cache-control": response.headers.get("cache-control") } });
  }
  const result = new Response(request.method === "HEAD" ? null : response.body, response);
  result.headers.set("x-eacc-edge-cache", hit ? "HIT" : "MISS");
  return result;
}
