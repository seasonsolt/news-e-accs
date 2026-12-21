// /api/admin/*: queries are GET, creation POST, edits PATCH, business commands POST.
// Every route goes through adminHandler (session + CSRF); manual changes are audited in the modules.
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AdminSourceUpdate } from "@aihot/contracts/admin";
import { REPO_ROOT } from "@aihot/backend/config";
import { actorOf } from "@aihot/backend/admin/auth";
import { siteAnalyticsOverview, subscribeFunnel } from "@aihot/backend/admin/analytics";
import { growthFunnel, growthJourneys, growthOverview, growthRetention } from "@aihot/backend/admin/growth";
import { weeklyReadings } from "@aihot/backend/admin/metrics";
import { newsletterOverview } from "@aihot/backend/admin/newsletter";
import {
  findWechatIllustrations, previewWechatVideoCoverHtml, previewWechatVideoHtml, pushWechatDraft, removeWechatIllustration, requestWechatIllustration, requestWechatVideoScript, saveWechatEdits, saveWechatVideoScript, uploadWechatIllustration,
  wechatCoverPng, wechatExport, wechatIllustrationJpeg, wechatIssues,
} from "@aihot/backend/admin/wechat";
import { navCounts } from "@aihot/backend/admin/navigation";
import { listAudit } from "@aihot/backend/audit";
import { importSelectBenchRun, listSelectBenchRuns, selectBenchRun } from "@aihot/backend/admin/selectbench";
import { modelsOverview, switchModel } from "@aihot/backend/admin/models";
import { contentChain, overrideFields, rerun, searchContent, setSeoIndexed, setVisibility } from "@aihot/backend/admin/content";
import { detachFromFact, mergeStories } from "@aihot/backend/events/corrections";
import { banFeedbackEmail, banSource, eraseFeedback, feedbackScreenshot, listFeedback, markFeedbackSeen, unbanSource, updateFeedback } from "@aihot/backend/admin/feedback";
import { requeueFailedArticles, runsOverview } from "@aihot/backend/admin/runs";
import { resolveDelivery } from "@aihot/backend/notify/deliver";
import { releaseReceipt } from "@aihot/backend/operations/recover";
import { replaceContactQr, setTargetEnabled, settingsOverview, updateBudget } from "@aihot/backend/admin/settings";
import { createSource, fetchNow, listSources, previewSource, previewStoredSource, sourceDetail, updateSource } from "@aihot/backend/admin/sources";
import { sendProblem } from "../http/respond.ts";
import { adminHandler } from "./admin-auth.ts";

// What every admin route reads its request with (the modules' admin routes too).
type Q = Record<string, string | undefined>;
export const q = (req: FastifyRequest) => req.query as Q;
export const body = <T = Record<string, unknown>>(req: FastifyRequest) => (req.body ?? {}) as T;
export const param = (req: FastifyRequest, name: string) => (req.params as Record<string, string>)[name]!;
const notFound = (req: FastifyRequest, reply: FastifyReply) => sendProblem(req, reply, { status: 404, code: "not_found", detail: "Not found." });
export const orNotFound = <T>(req: FastifyRequest, reply: FastifyReply, value: T | null) => (value === null || value === undefined ? notFound(req, reply) : value);
export const page = (req: FastifyRequest) => Math.max(1, Number(q(req).page) || 1);

function decodeImage(dataUrl: unknown): Buffer {
  const m = /^data:image\/(png|jpeg|webp);base64,(.+)$/s.exec(String(dataUrl ?? ""));
  if (!m) throw Object.assign(new Error("image must be a PNG, JPEG or WebP data URL"), { statusCode: 400 });
  return Buffer.from(m[2]!, "base64");
}

export function registerAdmin(app: FastifyInstance) {
  // Sources
  app.get("/api/admin/sources", adminHandler(async (req) => {
    const f = q(req);
    return listSources({ q: f.q, kind: f.kind, health: f.health, mode: f.mode, use: f.use, enabled: f.enabled as "true" | "false" | undefined, page: page(req) });
  }));
  app.post("/api/admin/sources", adminHandler(async (req, _reply, admin) => createSource(body(req), actorOf(admin))));
  app.post("/api/admin/sources/preview", adminHandler(async (req) => previewSource(body(req) as never)));
  app.get("/api/admin/sources/:id", adminHandler(async (req, reply) => orNotFound(req, reply, await sourceDetail(param(req, "id")))));
  app.patch("/api/admin/sources/:id", adminHandler(async (req, reply, admin) => {
    const b = body<AdminSourceUpdate>(req);
    return orNotFound(req, reply, await updateSource(param(req, "id"), b, actorOf(admin)));
  }));
  app.post("/api/admin/sources/:id/preview", adminHandler(async (req, reply) => orNotFound(req, reply, await previewStoredSource(param(req, "id")))));
  app.post("/api/admin/sources/:id/fetch", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await fetchNow(param(req, "id"), actorOf(admin)))));

  // Content and events
  app.get("/api/admin/content", adminHandler(async (req) => ({ rows: await searchContent(q(req).q ?? "") })));
  app.get("/api/admin/content/:id", adminHandler(async (req, reply) => orNotFound(req, reply, await contentChain(param(req, "id")))));
  app.post("/api/admin/content/:id/visibility", adminHandler(async (req, _reply, admin) => setVisibility(param(req, "id"), body(req) as never, actorOf(admin))));
  app.post("/api/admin/content/:id/seo", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await setSeoIndexed(param(req, "id"), body(req) as never, actorOf(admin)))));
  app.post("/api/admin/content/:id/override", adminHandler(async (req, _reply, admin) => overrideFields(param(req, "id"), body(req) as never, actorOf(admin))));
  app.post("/api/admin/content/:id/rerun", adminHandler(async (req, reply, admin) => {
    const b = body<import("@aihot/contracts/admin").AdminRerun>(req);
    const requestId = String(req.headers["idempotency-key"] ?? "");
    return orNotFound(req, reply, await rerun(param(req, "id"), b.step, requestId, actorOf(admin), { preview: b.preview, version: b.version }));
  }));
  app.post("/api/admin/content/:id/detach", adminHandler(async (req, _reply, admin) => detachFromFact(param(req, "id"), String(body(req).reason ?? ""), actorOf(admin))));
  app.post("/api/admin/stories/merge", adminHandler(async (req, _reply, admin) => {
    const b = body<{ from: number; into: number; reason: string }>(req);
    return mergeStories(Number(b.from), Number(b.into), b.reason, actorOf(admin));
  }));

  // Feedback
  app.get("/api/admin/feedback", adminHandler(async (req) => {
    const f = q(req);
    return listFeedback({ status: f.status, kind: f.kind, idea: f.idea, q: f.q, page: page(req) });
  }));
  app.post("/api/admin/feedback/seen", adminHandler(async (req) => {
    const raw = body<{ ids?: unknown }>(req).ids;
    if (!Array.isArray(raw) || raw.some((id) => typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0)) {
      throw Object.assign(new Error("ids must be positive integers"), { statusCode: 400 });
    }
    return markFeedbackSeen(raw);
  }));
  app.patch("/api/admin/feedback/:id", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await updateFeedback(Number(param(req, "id")), body(req) as never, actorOf(admin)))));
  app.post("/api/admin/feedback/:id/erase", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await eraseFeedback(Number(param(req, "id")), String(body(req).reason ?? ""), actorOf(admin)))));
  app.get("/api/admin/feedback/:id/screenshot", adminHandler(async (req, reply) => {
    const file = await feedbackScreenshot(Number(param(req, "id")));
    const data = file ? await readFile(file).catch(() => null) : null;
    if (!data) return notFound(req, reply);
    const ext = file!.split(".").pop();
    return reply.type(ext === "jpeg" || ext === "jpg" ? "image/jpeg" : `image/${ext}`).send(data);
  }));
  app.post("/api/admin/feedback-bans", adminHandler(async (req, reply, admin) => {
    const b = body<{ sourceHash: string; feedbackId?: number; reason: string }>(req);
    if (b.feedbackId !== undefined) await banFeedbackEmail(b.feedbackId, b.reason, actorOf(admin));
    else await banSource(b.sourceHash, b.reason, actorOf(admin));
    return reply.code(204).send();
  }));
  app.delete("/api/admin/feedback-bans/:hash", adminHandler(async (req, reply, admin) => {
    await unbanSource(param(req, "hash"), actorOf(admin));
    return reply.code(204).send();
  }));

  // Runs
  app.get("/api/admin/runs", adminHandler(async () => runsOverview()));
  app.post("/api/admin/receipts/:id/release", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await releaseReceipt(Number(param(req, "id")), body(req) as never, actorOf(admin)))));
  app.post("/api/admin/deliveries/:id/resolve", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await resolveDelivery(Number(param(req, "id")), body(req) as never, actorOf(admin)))));
  app.post("/api/admin/processing/requeue", adminHandler(async (req, _reply, admin) => requeueFailedArticles(body(req) as never, actorOf(admin))));


  // Settings
  app.get("/api/admin/settings", adminHandler(async () => settingsOverview()));
  app.post("/api/admin/settings/contact-qr", adminHandler(async (req, _reply, admin) => {
    const b = body<{ slot: "wechatQr" | "feishuQr"; image: string }>(req);
    return replaceContactQr({ slot: b.slot, data: decodeImage(b.image) }, actorOf(admin));
  }));
  app.post("/api/admin/notify-targets/:key", adminHandler(async (req, reply, admin) => {
    const b = body<{ enabled: boolean; reason: string }>(req);
    return orNotFound(req, reply, await setTargetEnabled(param(req, "key"), !!b.enabled, b.reason, actorOf(admin)));
  }));
  app.put("/api/admin/budgets/:service", adminHandler(async (req, _reply, admin) => updateBudget(param(req, "service"), body(req) as never, actorOf(admin))));


  // Newsletter and site analytics
  app.get("/api/admin/newsletter", adminHandler(async (req) => {
    const f = q(req);
    return newsletterOverview(Number(f.days) || 30, page(req));
  }));
  app.get("/api/admin/wechat", adminHandler(async (req) => wechatExport(q(req).date)));
  app.get("/api/admin/wechat/issues", adminHandler(async () => wechatIssues()));
  app.get("/api/admin/wechat/:date/cover.png", adminHandler(async (req, reply) => {
    const png = await wechatCoverPng(param(req, "date"));
    // The address carries the cover's content hash, so a cached copy is never stale.
    return png ? reply.type("image/png").header("cache-control", "private, max-age=31536000, immutable").send(png) : notFound(req, reply);
  }));
  app.get("/api/admin/wechat/:date/illustration.jpg", adminHandler(async (req, reply) => {
    const jpeg = await wechatIllustrationJpeg(param(req, "date"), String(q(req).entry ?? ""));
    // The address carries the picture's file name, so a cached copy is never stale.
    return jpeg ? reply.type("image/jpeg").header("cache-control", "private, max-age=31536000, immutable").send(jpeg) : notFound(req, reply);
  }));
  app.post("/api/admin/wechat/:date/illustration", adminHandler(async (req, _reply, admin) => requestWechatIllustration(param(req, "date"), body(req), actorOf(admin))));
  app.post("/api/admin/wechat/:date/illustrations/find", adminHandler(async (req, _reply, admin) => findWechatIllustrations(param(req, "date"), actorOf(admin))));
  app.post("/api/admin/wechat/:date/illustration/upload", adminHandler(async (req, _reply, admin) => {
    const b = body<{ entry: string; image: string }>(req);
    return uploadWechatIllustration(param(req, "date"), { entry: b.entry, image: decodeImage(b.image) }, actorOf(admin));
  }));
  app.delete("/api/admin/wechat/:date/illustration", adminHandler(async (req, _reply, admin) => removeWechatIllustration(param(req, "date"), body<{ entry: string }>(req).entry, actorOf(admin))));
  app.post("/api/admin/wechat/:date/video", adminHandler(async (req, _reply, admin) => requestWechatVideoScript(param(req, "date"), actorOf(admin))));
  app.put("/api/admin/wechat/:date/video", adminHandler(async (req, _reply, admin) => saveWechatVideoScript(param(req, "date"), body(req), actorOf(admin))));
  app.post("/api/admin/wechat/:date/video/preview", adminHandler(async (req, reply) => {
    const b = body<{ script?: unknown; showSafeOverlay?: boolean; visualStyle?: string }>(req);
    const out = await previewWechatVideoHtml(param(req, "date"), b);
    if (!out) return notFound(req, reply);
    reply.header("cache-control", "no-store");
    const accept = String(req.headers.accept ?? "");
    if (accept.includes("text/html") && !accept.includes("application/json")) return reply.type("text/html; charset=UTF-8").send(out.html);
    return out;
  }));
  app.get("/api/admin/wechat/:date/video/preview", adminHandler(async (req, reply) => {
    const query = q(req);
    const out = await previewWechatVideoHtml(param(req, "date"), { showSafeOverlay: query.safe !== "0", visualStyle: query.visualStyle ?? query.style });
    if (!out) return notFound(req, reply);
    return reply.type("text/html; charset=UTF-8").header("cache-control", "no-store").send(out.html);
  }));
  app.post("/api/admin/wechat/:date/video/cover-preview", adminHandler(async (req, reply) => {
    const b = body<{ script?: unknown; cropMode?: string; visualStyle?: string }>(req);
    const out = await previewWechatVideoCoverHtml(param(req, "date"), b);
    if (!out) return notFound(req, reply);
    reply.header("cache-control", "no-store");
    const accept = String(req.headers.accept ?? "");
    if (accept.includes("text/html") && !accept.includes("application/json")) return reply.type("text/html; charset=UTF-8").send(out.html);
    return out;
  }));
  app.get("/api/admin/wechat/:date/video/cover-preview", adminHandler(async (req, reply) => {
    const query = q(req);
    const out = await previewWechatVideoCoverHtml(param(req, "date"), { cropMode: query.crop, visualStyle: query.visualStyle ?? query.style });
    if (!out) return notFound(req, reply);
    return reply.type("text/html; charset=UTF-8").header("cache-control", "no-store").send(out.html);
  }));
  const VIDEO_FONTS = new Set(["noto-sans-sc-400.ttf", "noto-sans-sc-700.ttf"]);
  app.get("/api/admin/wechat/video-font/:file", adminHandler(async (req, reply) => {
    const file = param(req, "file");
    if (!VIDEO_FONTS.has(file)) return notFound(req, reply);
    const data = await readFile(path.join(REPO_ROOT, "assets/og-fonts", file)).catch(() => null);
    if (!data) return notFound(req, reply);
    return reply.type("font/ttf").header("cache-control", "private, max-age=31536000, immutable").send(data);
  }));
  app.post("/api/admin/wechat/:date/draft", adminHandler(async (req, _reply, admin) => pushWechatDraft(param(req, "date"), actorOf(admin))));
  app.put("/api/admin/wechat/:date", adminHandler(async (req, _reply, admin) => saveWechatEdits(param(req, "date"), body(req), actorOf(admin))));
  app.get("/api/admin/analytics", adminHandler(async (req) => siteAnalyticsOverview(Number(q(req).days) || 30)));
  app.get("/api/admin/analytics/subscribe", adminHandler(async (req) => subscribeFunnel(Number(q(req).days) || 30)));
  app.get("/api/admin/metrics", adminHandler(async (req) => weeklyReadings(Number(q(req).weeks) || 12)));
  app.get("/api/admin/growth", adminHandler(async (req) => growthOverview(q(req))));
  app.get("/api/admin/growth/funnel", adminHandler(async (req) => growthFunnel(q(req))));
  app.get("/api/admin/growth/retention", adminHandler(async (req) => growthRetention(q(req))));
  app.get("/api/admin/growth/journeys", adminHandler(async (req) => growthJourneys(q(req))));

  // Models and evaluation
  app.get("/api/admin/models", adminHandler(async (req) => modelsOverview(Math.min(90, Number(q(req).days) || 7))));
  app.post("/api/admin/models/:capability", adminHandler(async (req, _reply, admin) => {
    const b = body<{ model: string | null; reason: string }>(req);
    return switchModel(param(req, "capability"), b.model ?? null, String(b.reason ?? ""), actorOf(admin));
  }));

  // SelectBench
  app.get("/api/admin/selectbench", adminHandler(async () => ({ runs: await listSelectBenchRuns() })));
  app.get("/api/admin/selectbench/:id", adminHandler(async (req, reply) => {
    const f = q(req);
    return orNotFound(req, reply, await selectBenchRun(param(req, "id"), { model: f.model, outcome: f.outcome, stratum: f.stratum, disagree: f.disagree === "1" }));
  }));
  app.post("/api/admin/selectbench/import", adminHandler(async (req, _reply, admin) => {
    const b = body<{ label: string; report: unknown }>(req);
    return importSelectBenchRun(b.report, String(b.label || "导入的对比运行"), actorOf(admin));
  }));

  // Attention counts for the navigation, and the audit trail.
  app.get("/api/admin/nav-counts", adminHandler(async () => navCounts()));
  app.get("/api/admin/audit", adminHandler(async (req) => listAudit({ subject: q(req).subject, action: q(req).action, page: page(req) })));
}
