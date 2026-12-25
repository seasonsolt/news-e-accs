// First-party site API (/api/site/*). Not public, not versioned, never called /api/v2.
// Reads through the same public read layer as v1; no cookies are read or set.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { isCategoryKey, isChannelKey, type CategoryKey, type ChannelKey } from "@aihot/contracts/taxonomy";
import type { ReportIndexResponse, ReportLatestPage, ReportNavigationResponse, NextReads, SearchSuggestions, SiteContact, TopicLink } from "@aihot/contracts/site";
import { InvalidCursorError } from "@aihot/backend/lib/cursor";
import { FEATURES } from "@aihot/industry/features";
import { exportMarkdown, loadItemDetail } from "@aihot/backend/publication/detail";
import { itemUrl } from "@aihot/backend/publication/links";
import { distributionLanguage, EditionUnavailableError } from "@aihot/backend/publication/distribution";
import { loadPool, SearchBusyError } from "@aihot/backend/publication/pool";
import { loadTimeline } from "@aihot/backend/publication/timeline";
import { loadEarlierItem } from "@aihot/backend/publication/earlier";
import { loadStoryFollowups } from "@aihot/backend/publication/followups";
import { loadGroupReports } from "@aihot/backend/publication/groups";
import { hotSearchLinks, loadHotStrip } from "@aihot/backend/publication/hot";
import { loadChronicle, timeMachineBounds } from "@aihot/backend/publication/chronicle";
import { beijingDate, beijingDayEnd, isValidDate } from "@aihot/contracts/time";
import { loadChangelog, siteMeta } from "@aihot/backend/site/meta";
import { loadContact, loadMakerAvatar } from "@aihot/backend/site/contact";
import { loadSiteStats } from "@aihot/backend/site/stats";
import { itemAvailability } from "@aihot/backend/publication/availability";
import { listTopicSummaries, loadTopicPage, topicBrowseLinks, topicLinks } from "@aihot/backend/publication/topics";
import { registerFeedback } from "./feedback.ts";
import { registerNewsletter } from "./newsletter.ts";
import { serverModules } from "@aihot/backend/modules";
import { loadHot, loadStoryDetail, resolveStory, storyWasReported } from "@aihot/backend/publication/stories";
import { listReports, loadReport, reportKeyAt, reportNavigation, loadReportNavigation, loadReportMonth, type ReportKind } from "@aihot/backend/publication/reports";
import { cached } from "@aihot/backend/lib/cache";
import { looseQuery, QueryError, sendJsonWithEtag as sendOriginalJson, sendProblem } from "../http/respond.ts";

import { localizePublication } from "@aihot/backend/publication/content-language";
const editionLang = (req: FastifyRequest) => (looseQuery(req).lang === "en" ? "en" : "zh");

/** Topic chips are site vocabulary, named in the requested edition's language like the rest of the page. */
const withTopicNames = <T extends { topics: TopicLink[] }>(req: FastifyRequest, detail: T): T =>
  ({ ...detail, topics: topicLinks(detail.topics.map((t) => t.slug), editionLang(req)) });

async function sendJsonWithEtag(req: FastifyRequest, reply: FastifyReply, payload: unknown, opts: Parameters<typeof sendOriginalJson>[3]) {
  const lang = editionLang(req);
  const localized = await localizePublication(payload, lang, opts.etagPrefix === "item-original");
  // The URL includes lang, and the ETag fingerprints that exact edition including fallback status.
  const content = opts.etagOf && typeof opts.etagOf === "object" && localized && typeof localized === "object"
    ? Object.fromEntries(Object.keys(opts.etagOf).map(key => [key, (localized as Record<string, unknown>)[key]])) : localized;
  return sendOriginalJson(req, reply, localized, { ...opts, etagOf: { lang, content } });
}

type Handler = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;


class BadRequest extends Error {}

export function siteHandler(fn: Handler): Handler {
  return async (req, reply) => {
    try {
      const languages = new URL(req.raw.url ?? req.url, "http://localhost").searchParams.getAll("lang");
      if (languages.length > 1 || languages.some(lang => lang !== "en" && lang !== "zh")) throw new BadRequest("lang must be a single en or zh value");
      return await fn(req, reply);
    } catch (error) {
      if (error instanceof EditionUnavailableError) return sendProblem(req, reply, { status: 503, code: "edition_unavailable", detail: "The requested stored edition is not ready", retryAfter: 60 });
      if (error instanceof BadRequest || error instanceof QueryError) return sendProblem(req, reply, { status: 400, code: "invalid_request", detail: error.message });
      if (error instanceof InvalidCursorError) return sendProblem(req, reply, { status: 400, code: "invalid_cursor", detail: error.message });
      if (error instanceof SearchBusyError) {
        req.log = req.log.child({ reason: "search_capacity_exhausted" });
        return sendProblem(req, reply, { status: 503, code: "temporarily_unavailable", detail: "search busy", retryAfter: error.retryAfter });
      }
      req.log.error({ err: error, path: req.url.split("?")[0] }, "site api error");
      return sendProblem(req, reply, { status: 503, code: "temporarily_unavailable", detail: "temporarily unavailable", retryAfter: 10 });
    }
  };
}

/** A settled past day's slice: it changes only when an editor reworks that day. */
export const PAST_SLICE_CACHE = "public, max-age=3600, s-maxage=86400";

/**
 * The time machine's `at` (a Beijing YYYY-MM-DD): null for the live view (absent, today, or the feature
 * off); a later day is a bad request.
 */
export function parseAt(raw: string | undefined): string | null {
  if (!FEATURES.timeMachine || !raw) return null;
  if (!isValidDate(raw)) throw new BadRequest("invalid at");
  const today = beijingDate(Date.now());
  if (raw > today) throw new BadRequest("at is in the future");
  return raw === today ? null : raw;
}

export interface FilterParams {
  channel: ChannelKey;
  category: CategoryKey | null;
  tag: string | null;
}

export function parseFilters(q: Record<string, string>): FilterParams {
  const channel = q.channel ?? "all";
  if (!isChannelKey(channel)) throw new BadRequest("invalid channel");
  const category = q.category ?? null;
  if (category !== null && !isCategoryKey(category)) throw new BadRequest("invalid category");
  const tag = q.tag?.trim() ? q.tag.trim().slice(0, 60) : null;
  return { channel, category: category as CategoryKey | null, tag };
}

export function registerSite(app: FastifyInstance) {
  app.get("/api/site/meta", siteHandler(async (req, reply) => {
    return sendJsonWithEtag(req, reply, siteMeta(), { etagPrefix: "meta", cacheControl: "public, max-age=60, s-maxage=60" });
  }));


  app.get("/api/site/timeline", siteHandler(async (req, reply) => {
    const q = looseQuery(req);
    const filters = parseFilters(q);
    const limit = Math.min(Math.max(Number(q.limit) || 20, 1), 40);
    const at = parseAt(q.at);
    const data = await loadTimeline({ ...filters, cursor: q.cursor || null, limit, at });
    // Any cache in front and the home page built from this answer share one absolute deadline.
    // A past day's slice is settled and keeps longer.
    if (!at) reply.header("X-Accel-Expires", `@${Math.floor(Date.now() / 1000) + 180}`);
    return sendJsonWithEtag(req, reply, data, { etagPrefix: "tl", cacheControl: at ? PAST_SLICE_CACHE : "public, max-age=180, s-maxage=180" });
  }));

  app.get("/api/site/pool", siteHandler(async (req, reply) => {
    const q = looseQuery(req);
    const filters = parseFilters(q);
    const page = Math.min(Math.max(Number(q.page) || 1, 1), 50);
    const search = q.q?.trim() ? q.q.trim().slice(0, 200) : null;
    const tab = q.tab === "relevance" ? "relevance" : "time";
    const firstPage = !search && page === 1;
    const [data, hot] = await Promise.all([
      loadPool({ ...filters, q: search, tab, page, lang: q.lang === "en" ? "en" : "zh" }),
      firstPage ? loadHotStrip() : null,
    ]);
    return sendJsonWithEtag(req, reply, { ...data, hot }, { etagPrefix: "pool", cacheControl: "public, max-age=180, s-maxage=180" });
  }));

  app.get("/api/site/items/:id", siteHandler(async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "item not found" });
    // The English edition reads the original body (which is English for native items); Chinese the Chinese text.
    const result = await loadItemDetail(id, looseQuery(req).lang === "en" ? "original" : "zh");
    if (result.kind === "not_found") return sendProblem(req, reply, { status: 404, code: "not_found", detail: "item not found", cacheControl: "public, max-age=60" });
    return sendJsonWithEtag(req, reply, withTopicNames(req, result.item), { etagPrefix: "item", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get("/api/site/items/:id/original", siteHandler(async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "item not found" });
    const result = await loadItemDetail(id, "original");
    if (result.kind === "not_found") return sendProblem(req, reply, { status: 404, code: "not_found", detail: "item not found", cacheControl: "public, max-age=60" });
    return sendJsonWithEtag(req, reply, withTopicNames(req, result.item), { etagPrefix: "item-original", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get("/api/site/items/:id/earlier", siteHandler(async (req, reply) => {
    const result = await loadEarlierItem((req.params as { id: string }).id);
    return sendJsonWithEtag(req, reply, await localizePublication(result, looseQuery(req).lang ?? "zh"), { etagPrefix: "item-earlier", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get("/api/site/stories/:publicId/followups", siteHandler(async (req, reply) => {
    const result = await loadStoryFollowups((req.params as { publicId: string }).publicId);
    if (!result) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "story not found" });
    return reply.header("Cache-Control", "no-store").send(await localizePublication(result, looseQuery(req).lang ?? "zh"));
  }));

  app.get("/api/site/groups/:factId/reports", siteHandler(async (req, reply) => {
    const data = await loadGroupReports({ factPublicId: (req.params as { factId: string }).factId, ...parseFilters(looseQuery(req)) });
    if (!data) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "reading group unavailable" });
    return reply.header("Cache-Control", "no-store").send(await localizePublication(data, looseQuery(req).lang ?? "zh"));
  }));

  app.get("/api/site/contact", siteHandler(async (req, reply) => {
    const [contact, makerAvatar] = await Promise.all([loadContact(), loadMakerAvatar()]);
    const body: SiteContact = { ...contact, makerAvatar };
    return sendJsonWithEtag(req, reply, body, { etagPrefix: "contact", cacheControl: "public, max-age=300, s-maxage=300" });
  }));

  app.get("/api/site/stats", siteHandler(async (req, reply) => {
    return sendJsonWithEtag(req, reply, await loadSiteStats(), { etagPrefix: "stats", cacheControl: "public, max-age=300, s-maxage=300" });
  }));

  app.get("/api/site/changelog", siteHandler(async (req, reply) => {
    return sendJsonWithEtag(req, reply, loadChangelog(looseQuery(req).lang === "en" ? "en" : "zh"), { etagPrefix: "changelog", cacheControl: "public, max-age=300, s-maxage=300" });
  }));

  app.get("/api/site/items/availability", siteHandler(async (req, reply) => {
    const ids = (looseQuery(req).ids ?? "").split(",").filter(Boolean);
    reply.header("Cache-Control", "no-store");
    return reply.send(await itemAvailability(ids));
  }));

  app.get("/api/site/topics", siteHandler(async (req, reply) => {
    return sendJsonWithEtag(req, reply, await listTopicSummaries(editionLang(req)), { etagPrefix: "topics", cacheControl: "public, max-age=300, s-maxage=300" });
  }));

  app.get("/api/site/next-reads", siteHandler(async (req, reply) => {
    const lang = editionLang(req);
    const readEssay = serverModules().find((m) => m.nextRead)?.nextRead;
    const [dailies, strip, essay] = await Promise.all([
      listReports("daily", 1),
      loadHotStrip(),
      readEssay ? readEssay(lang).catch(() => null) : Promise.resolve(null),
    ]);
    const body: NextReads = {
      daily: dailies[0] ?? null,
      hot: (strip ?? []).flatMap((e) => (e.storyPublicId ? [{ rank: e.rank, title: e.title, storyPublicId: e.storyPublicId }] : [])),
      ...(essay ? { essay } : {}),
    };
    return sendJsonWithEtag(req, reply, body, { etagPrefix: "next-reads", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get('/api/site/search/suggestions', siteHandler(async (req, reply) => {
    const body: SearchSuggestions = { topics: topicBrowseLinks(editionLang(req)), hot: await hotSearchLinks() };
    return sendJsonWithEtag(req, reply, body, { etagPrefix: 'suggestions', cacheControl: 'public, max-age=30, s-maxage=30, must-revalidate' });
  }));

  app.get("/api/site/topics/:slug", siteHandler(async (req, reply) => {
    const slug = (req.params as { slug: string }).slug;
    const data = await loadTopicPage(slug, Number(looseQuery(req).page ?? 1), undefined, editionLang(req));
    if (!data) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "topic page not found", cacheControl: "public, max-age=60" });
    return sendJsonWithEtag(req, reply, data, { etagPrefix: "topic", cacheControl: "public, max-age=180, s-maxage=180" });
  }));

  registerFeedback(app);
  registerNewsletter(app);

  app.get("/api/site/hot", siteHandler(async (req, reply) => {
    const at = parseAt(looseQuery(req).at);
    const data = await loadHot(at ? beijingDayEnd(at) : null);
    return sendJsonWithEtag(req, reply, data, { etagPrefix: "hot", cacheControl: at ? PAST_SLICE_CACHE : "public, max-age=30, s-maxage=30" });
  }));

  if (FEATURES.timeMachine) {
    app.get("/api/site/chronicle", siteHandler(async (req, reply) => {
      return sendJsonWithEtag(req, reply, loadChronicle(looseQuery(req).lang === "en" ? "en" : "zh"), { etagPrefix: "chronicle", cacheControl: "public, max-age=600, s-maxage=3600" });
    }));
    app.get("/api/site/chronicle/bounds", siteHandler(async (req, reply) => {
      return sendJsonWithEtag(req, reply, await timeMachineBounds(), { etagPrefix: "chronicle-bounds", cacheControl: "public, max-age=300, s-maxage=600" });
    }));
  }

  app.get("/api/site/stories/:publicId", siteHandler(async (req, reply) => {
    const publicId = (req.params as { publicId: string }).publicId;
    const found = await resolveStory(publicId);
    if (found.kind === "merged") {
      return reply.code(308).header("Location", `/api/site/stories/${found.target}`).header("Cache-Control", "public, max-age=300").send({ mergedInto: found.target });
    }
    if (found.kind === "not_found") return sendProblem(req, reply, { status: 404, code: "not_found", detail: "story not found", cacheControl: "public, max-age=60" });
    const data = await loadStoryDetail(found.storyId);
    // A story that previously carried factual reports but has none left (withdrawn or moved to signal-only)
    // answers 410 Gone so search engines drop the retired URL instead of retrying it as a 404. Mention-only
    // stories were never public events and remain 404.
    if (!data) {
      if (await storyWasReported(found.storyId)) {
        return sendProblem(req, reply, { status: 410, code: "gone", detail: "story no longer public", cacheControl: "public, max-age=300, s-maxage=3600" });
      }
      return sendProblem(req, reply, { status: 404, code: "not_found", detail: "story not found", cacheControl: "public, max-age=60" });
    }
    return sendJsonWithEtag(req, reply, withTopicNames(req, data), { etagPrefix: "story", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get("/api/site/reports/:kind", siteHandler(async (req, reply) => {
    const kind = (req.params as { kind: string }).kind;
    if (!["daily", "weekly", "monthly"].includes(kind)) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "unknown report kind" });
    const body: ReportIndexResponse = { kind: kind as ReportKind, items: await listReports(kind as ReportKind) };
    return sendJsonWithEtag(req, reply, body, { etagPrefix: "reports", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  // The latest report page needs its archive selector and the report in one HTTP request.
  app.get("/api/site/reports/:kind/latest-page", siteHandler(async (req, reply) => {
    const kind = (req.params as { kind: string }).kind;
    if (!["daily", "weekly", "monthly"].includes(kind)) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "unknown report kind" });
    const index = await listReports(kind as ReportKind);
    const report = index[0] ? await loadReport(kind as ReportKind, index[0].key) : null;
    const body: ReportLatestPage = { index: reportNavigation(kind as ReportKind, index, report?.key ?? ""), report };
    return sendJsonWithEtag(req, reply, body, { etagPrefix: "report-latest", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get("/api/site/reports/:kind/navigation/:key", siteHandler(async (req, reply) => {
    const { kind, key } = req.params as { kind: string; key: string };
    if (!["daily", "weekly", "monthly"].includes(kind) || !/^\d{4}-(\d{2}(-\d{2})?|W\d{2})$/.test(key)) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "report not found" });
    const body: ReportNavigationResponse = { items: await loadReportNavigation(kind as ReportKind, key) };
    return sendJsonWithEtag(req, reply, body, { etagPrefix: "report-navigation", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  // Time machine: which issue of this kind a reader at that day would have had last.
  app.get("/api/site/reports/:kind/at/:date", siteHandler(async (req, reply) => {
    const { kind, date } = req.params as { kind: string; date: string };
    if (!["daily", "weekly", "monthly"].includes(kind)) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "unknown report kind" });
    const at = parseAt(date) ?? beijingDate(Date.now());
    const key = await reportKeyAt(kind as ReportKind, at);
    return sendJsonWithEtag(req, reply, { key }, { etagPrefix: "report-at", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get("/api/site/reports/daily/months/:month", siteHandler(async (req, reply) => {
    const { month } = req.params as { month: string };
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "month not found" });
    const body: ReportNavigationResponse = { items: await loadReportMonth("daily", month) };
    return sendJsonWithEtag(req, reply, body, { etagPrefix: "report-month", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get("/api/site/reports/:kind/:key", siteHandler(async (req, reply) => {
    const { kind, key } = req.params as { kind: string; key: string };
    if (!["daily", "weekly", "monthly"].includes(kind) || !/^\d{4}-(\d{2}(-\d{2})?|W\d{2})$/.test(key)) {
      return sendProblem(req, reply, { status: 404, code: "not_found", detail: "report not found" });
    }
    const data = await loadReport(kind as ReportKind, key);
    if (!data) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "report not found", cacheControl: "public, max-age=60" });
    return sendJsonWithEtag(req, reply, data, { etagPrefix: "report", cacheControl: "public, max-age=120, s-maxage=120" });
  }));

  // Markdown export: attachment, 404 when there is nothing to export (same predicate as the button).
  app.get("/items/:id/markdown", siteHandler(async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) return reply.code(404).type("text/plain; charset=utf-8").send("Not found");
    const requestedLanguage = looseQuery(req).lang;
    if (requestedLanguage !== undefined && requestedLanguage !== "en" && requestedLanguage !== "zh") throw new BadRequest("lang must be en or zh");
    const md = await exportMarkdown(id, distributionLanguage(requestedLanguage));
    if (!md) return reply.code(404).header("Cache-Control", "public, max-age=60").type("text/plain; charset=utf-8").send("Not found");
    return reply
      .header("Content-Type", "text/markdown; charset=utf-8")
      .header("Content-Disposition", `attachment; filename="${md.filename}"`)
      .header("Cache-Control", "public, max-age=300, s-maxage=300")
      .header("X-Robots-Tag", "noindex")
      .header("Link", `<${itemUrl(id)}>; rel="canonical"`)
      .send(md.body);
  }));
}
