// e-acc.ai edge Worker: forwards every request to the news site (this repository, on DMIT behind a
// Cloudflare Tunnel) with the edge secret, and keeps anonymous public responses in the Cache API.
import { isCacheEligible, isCacheable } from "./cache.mjs";
import { handleNotifyEmail } from "./notify.mjs";
import { r2AssetKey, serveR2Asset } from "./r2-assets.mjs";

const SITE = "https://e-acc.ai";
const ORIGIN_CACHE_CONTROL = "x-eacc-origin-cache-control";
// /.well-known/ is excluded from isCacheEligible (cache.mjs), so visitor requests cannot read or poison this namespace.
const STALE_PREFIX = "/.well-known/eacc-stale";
const STALE_TTL_SECONDS = 3600;

/** The news site, which serves only requests carrying the edge secret (apps/web/server.ts). */
function toNews(request, env) {
  const url = new URL(request.url);
  const headers = new Headers(request.headers);
  headers.set("x-eacc-edge", env.EDGE_SECRET);
  headers.set("x-eacc-client-ip", request.headers.get("cf-connecting-ip") ?? "");
  headers.set("x-eacc-country", request.cf?.country ?? "");
  headers.set("x-forwarded-host", url.host);
  return fetch(new URL(`${url.pathname}${url.search}`, env.NEWS_ORIGIN), {
    method: request.method,
    headers,
    body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
    redirect: "manual",
  });
}

export default {
  async fetch(request, env, ctx) {
    const notify = await handleNotifyEmail(request, env);
    if (notify) return notify;
    const asset = r2AssetKey(request);
    if (asset) return serveR2Asset(request, asset, env, ctx);
    if (!isCacheEligible(request)) return toNews(request, env);
    const url = new URL(request.url);
    let search = url.search;
    if (url.pathname.endsWith(".data")) {
      // Public navigation returns all matched loaders; remove _routes without re-encoding the other parameters.
      const query = search.slice(1).split("&").filter((part) => !new URLSearchParams(`?${part}`).has("_routes")).join("&");
      search = query ? `?${query}` : "";
    }
    const key = new Request(`${SITE}${url.pathname}${search}`, { method: "GET" });
    const cache = caches.default;
    const cached = await cache.match(key);
    if (cached) {
      const result = new Response(request.method === "HEAD" ? null : cached.body, cached);
      const original = cached.headers.get(ORIGIN_CACHE_CONTROL);
      if (original) result.headers.set("cache-control", original);
      result.headers.delete(ORIGIN_CACHE_CONTROL);
      result.headers.set("x-eacc-edge-cache", "HIT");
      return result;
    }
    const staleKey = new Request(`${SITE}${STALE_PREFIX}${url.pathname}${search}`, { method: "GET" });
    let response;
    let originError;
    try {
      response = await toNews(request, env);
    } catch (error) {
      originError = error;
    }
    if (!response || response.status >= 500) {
      const stale = await cache.match(staleKey);
      if (stale) {
        if (response?.body) ctx.waitUntil(response.body.cancel().catch(() => {}));
        const result = new Response(request.method === "HEAD" ? null : stale.body, stale);
        result.headers.set("cache-control", "public, max-age=0, must-revalidate");
        result.headers.delete(ORIGIN_CACHE_CONTROL);
        result.headers.set("x-eacc-edge-cache", "STALE");
        return result;
      }
      if (originError) {
        return new Response("Origin unavailable", {
          status: 502,
          headers: { "cache-control": "no-store", "x-eacc-edge-cache": "MISS" },
        });
      }
      const result = new Response(request.method === "HEAD" ? null : response.body, response);
      result.headers.set("x-eacc-edge-cache", "MISS");
      return result;
    }
    // A HEAD miss has no body and must not populate the shared GET entry.
    if (request.method === "GET" && isCacheable(response)) {
      // The zone's Browser Cache TTL rewrites max-age on cached copies; keep the origin's header to restore on hits.
      const stored = new Response(response.clone().body, response);
      stored.headers.set(ORIGIN_CACHE_CONTROL, response.headers.get("cache-control"));
      const fallback = new Response(response.clone().body, response);
      fallback.headers.set("cache-control", `public, max-age=0, s-maxage=${STALE_TTL_SECONDS}`);
      fallback.headers.delete(ORIGIN_CACHE_CONTROL);
      ctx.waitUntil(Promise.all([cache.put(key, stored), cache.put(staleKey, fallback)]));
    }
    const result = new Response(request.method === "HEAD" ? null : response.body, response);
    result.headers.delete(ORIGIN_CACHE_CONTROL);
    result.headers.set("x-eacc-edge-cache", "MISS");
    return result;
  },
};
