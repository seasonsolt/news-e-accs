// This checkout's built site over the live site's public data, for looking at interface changes with real content.
//   npm run build -w @aihot/web && npm run ui:preview        → http://localhost:3100
// Only GET requests go to the live site (kept five minutes); every other method answers 204, so nothing is ever written.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { SITE } from "@aihot/site";
import { REVIEW } from "./review.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const KEEP_MS = 5 * 60_000;
const TYPES: Record<string, string> = { svg: "image/svg+xml", png: "image/png", webp: "image/webp", jpg: "image/jpeg", json: "application/json" };
type Kept = { at: number; status: number; type: string; body: Buffer };

export async function startPreview({ port = 3100, live = SITE.defaultUrl, siteUrl = `http://localhost:${port}` }: { port?: number; live?: string; siteUrl?: string } = {}) {
  const kept = new Map<string, Kept>();

  /** A file the api serves and this change edits: read from the checkout, or the preview would show the live copy. */
  async function ownFile(url: string): Promise<Kept | null> {
    const pathname = new URL(url, "http://x").pathname;
    const entry = Object.entries(REVIEW.files ?? {}).find(([prefix]) => pathname.startsWith(prefix));
    if (!entry) return null;
    const dir = path.join(ROOT, entry[1]);
    const file = path.join(dir, decodeURIComponent(pathname.slice(entry[0].length)));
    if (!file.startsWith(dir + path.sep)) return null;
    const body = await readFile(file).catch(() => null);
    return body && { at: Date.now(), status: 200, type: TYPES[path.extname(file).slice(1)] ?? "application/octet-stream", body };
  }

  async function read(url: string): Promise<Kept> {
    const old = kept.get(url);
    if (old && Date.now() - old.at < KEEP_MS) return old;
    let got = await ownFile(url);
    if (!got) {
      const r = await fetch(live + url, { headers: { "user-agent": "ui-preview" }, signal: AbortSignal.timeout(20_000) });
      const type = r.headers.get("content-type") ?? "application/octet-stream";
      let body = Buffer.from(await r.arrayBuffer());
      if (r.ok && REVIEW.respond && type.includes("json")) body = Buffer.from(JSON.stringify(REVIEW.respond(url, JSON.parse(body.toString()))));
      const filled = r.status === 404 ? await REVIEW.fill?.(url, async (other) => JSON.parse((await read(other)).body.toString())) : null;
      got = filled ? { at: Date.now(), status: 200, type: TYPES.json!, body: Buffer.from(JSON.stringify(filled)) } : { at: Date.now(), status: r.status, type, body };
    }
    if (got.status === 200 || got.status === 404) kept.set(url, got);
    return got;
  }

  const api = http.createServer(async (req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") return void res.writeHead(204).end();
    try {
      const got = await read(req.url!);
      res.writeHead(got.status, { "content-type": got.type }).end(got.body);
    } catch {
      res.writeHead(502, { "content-type": "application/json" }).end("{}");
    }
  });
  api.listen(0, "127.0.0.1");
  await once(api, "listening");

  const { port: apiPort } = api.address() as { port: number };
  const web = spawn(process.execPath, ["apps/web/server.ts"], {
    cwd: ROOT, stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, WEB_PORT: String(port), SITE_URL: siteUrl, TRUST_PROXY: "false", API_BASE_URL: `http://127.0.0.1:${apiPort}` },
  });
  const stop = () => { web.kill(); api.closeAllConnections(); api.close(); };
  process.on("exit", stop);
  const origin = `http://localhost:${port}`;
  for (let i = 0; i < 100; i++) {
    if (web.exitCode !== null) throw new Error(`The web server stopped (is port ${port} taken, or apps/web not built?)`);
    if (await fetch(`${origin}/terms`, { redirect: "manual" }).then((r) => r.status < 500, () => false)) return { origin, stop };
    await new Promise((r) => setTimeout(r, 200));
  }
  stop();
  throw new Error("The preview did not start in time");
}

if (import.meta.main) {
  const { origin } = await startPreview({ port: Number(process.env.PORT || 3100) });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => process.exit(0));
  console.log(`Preview: ${origin}`);
}
