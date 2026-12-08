// What scripts/wechat-video.ts on the editor's machine reads to render a day's 视频号 video: the v2
// storyboard hydrated with live story & media metadata, illustrations, and verified source images.
// Protected strictly by WECHAT_VIDEO_TOKEN (never an admin session); zero LLM calls.
import type { FastifyInstance } from "fastify";
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { illustrationJpeg } from "@aihot/backend/newsletter/wechat-illustrations";
import { dailyPlateImage, videoSpec } from "@aihot/backend/newsletter/wechat-video";
import { tokenMatches, unauthorized } from "./ingest.ts";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function registerWechatVideo(app: FastifyInstance) {
  app.get<{ Params: { date: string } }>("/api/wechat-video/:date", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!tokenMatches(req, "WECHAT_VIDEO_TOKEN")) return unauthorized(reply);
    if (!DATE.test(req.params.date)) return reply.code(400).send({ error: "date must be YYYY-MM-DD" });
    const spec = await videoSpec(req.params.date);
    return spec ?? reply.code(404).send({ error: "这一天还没有写好的口播稿：先在后台公众号工作台点「生成口播稿」。" });
  });

  app.get<{ Params: { date: string }; Querystring: { entry?: string } }>("/api/wechat-video/:date/illustration.jpg", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!tokenMatches(req, "WECHAT_VIDEO_TOKEN")) return unauthorized(reply);
    if (!DATE.test(req.params.date)) return reply.code(400).send({ error: "date must be YYYY-MM-DD" });
    const jpeg = await illustrationJpeg(req.params.date, String(req.query.entry ?? ""));
    return jpeg ? reply.type("image/jpeg").send(jpeg) : reply.code(404).send({ error: "no illustration" });
  });

  /** Serves today's daily editorial plate as JPEG so Mac mini pulls it without manual --plate. */
  app.get<{ Params: { date: string } }>("/api/wechat-video/:date/plate.jpg", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!tokenMatches(req, "WECHAT_VIDEO_TOKEN")) return unauthorized(reply);
    if (!DATE.test(req.params.date)) return reply.code(400).send({ error: "date must be YYYY-MM-DD" });
    const plate = await dailyPlateImage(req.params.date);
    return plate ? reply.type(plate.contentType).send(plate.body) : reply.code(404).send({ error: "no daily plate" });
  });

  /** Lists all available illustration and source media assets for the day's selected stories. */
  app.get<{ Params: { date: string } }>("/api/wechat-video/:date/media", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!tokenMatches(req, "WECHAT_VIDEO_TOKEN")) return unauthorized(reply);
    if (!DATE.test(req.params.date)) return reply.code(400).send({ error: "date must be YYYY-MM-DD" });
    const spec = await videoSpec(req.params.date);
    if (!spec) return reply.code(404).send({ error: "no video storyboard for this date" });
    return {
      date: spec.date,
      stories: spec.stories.map((s) => ({
        key: s.key,
        role: s.role,
        hasIllustration: s.hasIllustration,
        illustrationOrigin: s.illustrationOrigin,
        illustrationCredit: s.illustrationCredit,
        sourceIconUrl: s.sourceIconUrl,
        sourceMedia: s.sourceMedia,
      })),
    };
  });

  /** Proxies a verified source image/poster belonging to one of the day's stories (SSRF-safe allowlist). */
  app.get<{ Params: { date: string }; Querystring: { entry?: string; index?: string } }>("/api/wechat-video/:date/source-image", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!tokenMatches(req, "WECHAT_VIDEO_TOKEN")) return unauthorized(reply);
    if (!DATE.test(req.params.date)) return reply.code(400).send({ error: "date must be YYYY-MM-DD" });
    const spec = await videoSpec(req.params.date);
    const story = spec?.stories.find((s) => s.key === String(req.query.entry ?? ""));
    const idx = Math.max(0, Number(req.query.index) || 0);
    const asset = story?.sourceMedia[idx];
    const targetUrl = asset ? (asset.kind === "video" ? asset.poster : asset.url) : null;
    if (!targetUrl || !/^https?:\/\//.test(targetUrl)) return reply.code(404).send({ error: "no source image" });
    try {
      const res = await guardedFetch(targetUrl, {
        timeoutMs: 15_000,
        maxBytes: 12 * 1024 * 1024,
        headers: { accept: "image/jpeg,image/png,image/webp,image/avif,image/gif" },
      });
      if (res.status !== 200) return reply.code(502).send({ error: `upstream returned ${res.status}` });
      const headerType = res.headers.get("content-type")?.trim() ?? "";
      const match = /^image\/(jpeg|jpg|png|webp|gif|avif)\b/i.exec(headerType);
      if (!match) return reply.code(502).send({ error: "upstream did not return a supported image" });
      const sub = match[1]!.toLowerCase();
      return reply.type(`image/${sub === "jpg" ? "jpeg" : sub}`).send(res.body);
    } catch {
      return reply.code(502).send({ error: "failed to fetch source image" });
    }
  });
}
