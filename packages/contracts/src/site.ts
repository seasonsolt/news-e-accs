// First-party site API (/api/site/*). Not a public API: it may evolve with the website,
// but it is served from the same public read layer as v1, RSS and MCP.
import type { MentionTarget } from "./mentions.ts";
import type { CategoryKey, ChannelKey } from "./taxonomy.ts";
import { isoWeekRange, monthDay } from "./time.ts";

export type EditorialLanguage = "en" | "zh";
/** sourceLanguage is the editorial source, language is the actual returned copy. */
export interface ContentLanguage {
  requested: EditorialLanguage;
  status: "translated" | "original";
  sourceLanguage: string;
  language?: string;
}
export interface BodyContentLanguage {
  requested?: EditorialLanguage;
  status: "translated" | "original" | "original-english";
  sourceLanguage?: string;
  language?: string;
}

export interface SourceRef {
  /** The name readers see (publication/rules.ts publicSourceName), as is every source name here. */
  name: string;
}

export interface MediaView {
  kind: "image" | "video";
  /** The image; for a video its still, or the video's own address when it has none (never drawn). */
  url: string;
  /** Full image for an on-demand viewer; list previews stay small. */
  fullUrl?: string;
  width: number | null;
  height: number | null;
  alt: string | null;
  /** A video's still; null when there is none, and pages show a plain play tile. */
  poster: string | null;
  srcSet?: string;
}

/** An original page's share picture (og:image), shown with its report like a link preview. */
export interface PreviewImage {
  url: string;
  srcSet?: string;
  width: number | null;
  height: number | null;
}

/** The image proxy's AVIF variant of a rendition: its mode with this suffix, under the rendition's own signature. */
export const AVIF_MODE_SUFFIX = "-avif";

/** A proxied srcset's candidates as their AVIF variants, for a <picture> source ahead of the img's own. */
export function avifCandidates(srcSet: string): string {
  return srcSet.replace(/([?&]mode=[a-z0-9-]+)(?=&)/g, `$1${AVIF_MODE_SUFFIX}`);
}

/**
 * The post an item quotes, as its page shows it: its words and their translation as HTML from the same
 * renderer as the post's own text and the full RSS (paragraphs, lists, addresses as short links).
 */
export interface QuotedPostView {
  authorName: string;
  handle: string;
  url: string;
  html: string;
  translationHtml: string | null;
}

export interface XPostView {
  authorName: string;
  handle: string;
  avatarUrl: string | null;
  avatarSrcSet?: string;
  text: string;
  translation: string | null;
  /** translation: Chinese translation of the quoted post, when it is in another language. */
  quoted: { authorName: string; handle: string; text: string; url: string; translation: string | null } | null;
  media: MediaView[];
  /** The post publishes a long X Article: its page reads like an article, under a headline. */
  article: boolean;
}

export interface StoryRef {
  editorialLanguage?: EditorialLanguage;
  contentLanguage?: ContentLanguage;
  publicId: string;
  title: string;
}

/** One headline numeric takeaway card in a structured story briefing. */
export interface StoryMetric {
  label: string;
  value: string;
  detail?: string | null;
}

/** One model or system entry inside a benchmark comparison chart. */
export interface StoryBenchmarkEntry {
  model: string;
  value: number;
  display?: string | null;
  highlight?: boolean;
}

/** One grounded benchmark comparison (rendered as visual bars and, when shared, a matrix table). */
export interface StoryBenchmark {
  name: string;
  unit?: string | null;
  scaleMax?: number | null;
  lowerIsBetter?: boolean;
  note?: string | null;
  entries: StoryBenchmarkEntry[];
}

/** A compact structured specification, pricing, or deployment table grounded in the story's reports. */
export interface StorySpecTable {
  title: string;
  columns: string[];
  rows: string[][];
}

/** Optional structured visual data accompanying a story digest (metrics, benchmarks, and spec table). */
export interface StoryBrief {
  metrics?: StoryMetric[];
  benchmarks?: StoryBenchmark[];
  table?: StorySpecTable | null;
}

/** Already-public visuals from an official/first-party X post covering the same fact (strictly obeys showsPost). */
export interface FactMediaView {
  sourceName: string;
  itemId: string;
  postUrl: string;
  items: MediaView[];
}

/** What every site answer about an article carries; a card and a page each add the X post in their own form. */
export interface ItemSummary {
  editorialLanguage?: EditorialLanguage;
  contentLanguage?: ContentLanguage;
  id: string;
  title: string;
  originalTitle: string | null;
  summary: string | null;
  reason: string | null;
  source: SourceRef;
  links: { original: string };
  publishedAt: string | null;
  discoveredAt: string;
  timelineAt: string;
  category: CategoryKey | null;
  tags: string[];
  score: number | null;
  selected: boolean;
  channel: "news" | "x";
  story: StoryRef | null;
}

/** The fields rendered by a site feed card; full original text lives in the item detail. */
export interface FeedItemSummary extends Pick<ItemSummary, "editorialLanguage" | "contentLanguage" | "id" | "title" | "summary" | "reason" | "source" | "publishedAt" | "timelineAt" | "category" | "tags" | "score" | "selected" | "channel"> {
  x: (Pick<XPostView, "authorName" | "handle" | "avatarUrl" | "avatarSrcSet" | "media" | "article"> & {
    quoted: Omit<NonNullable<XPostView["quoted"]>, "url"> | null;
  }) | null;
  /** A web report's preview picture; X posts show their own media in `x`. */
  cover?: PreviewImage | null;
  /**
   * A selected report whose fact is represented by another report (全部动态 and search): that report,
   * so the card can say "同一件事，精选收录的是《…》" instead of claiming a seat of its own.
   */
  sameEvent?: { id: string; title: string } | null;
}

export interface GroupInfo {
  factId: string;
  /** Other public sources reporting this same news fact, under the current filters. */
  additionalSourceCount: number;
  /** Distinct public reports of this fact. */
  reportCount: number;
  /**
   * The selected reports of this fact under the current filters. The timeline's reader-side unread
   * filter keeps a group while any of them is unread; the timeline fills it, other callers omit it.
   */
  memberIds?: string[];
}

export interface TimelineCard {
  key: string;
  anchorAt: string;
  item: FeedItemSummary;
  group: GroupInfo | null;
}

export interface HotStripEntry {
  rank: number;
  title: string;
  heat: number;
  trend: "up" | "down" | "flat" | "new" | "unknown";
  storyPublicId: string | null;
  itemId: string | null;
  participants: HotParticipant[];
  participantCount: number;
  editorialLanguage?: EditorialLanguage;
  contentLanguage?: ContentLanguage;
}

export interface TimelineFilters {
  channel: ChannelKey;
  category: CategoryKey | null;
  tag: string | null;
  topic?: string | null;
  /** Time machine: the selected set as it stood at the end of this Beijing day (YYYY-MM-DD). */
  at?: string | null;
}

export interface TimelineResponse {
  filters: TimelineFilters;
  cards: TimelineCard[];
  nextCursor: string | null;
  dayCounts: Record<string, number>;
}

export interface PoolResponse {
  filters: TimelineFilters & { q: string | null; tab: "time" | "relevance" };
  items: FeedItemSummary[];
  page: number;
  pageCount: number;
  total: number;
  todayCount: number;
  freshness: string;
  /** The hot strip, on the first page of a listing (not search). */
  hot: HotStripEntry[] | null;
}

export interface OutlineEntry {
  id: string;
  text: string;
  level: number;
}

/**
 * An article page (/api/site/items/:id): the canonical article with the post and both bodies the
 * unified publication layer holds (exports read it); the site page gets SiteItemDetail.
 */
export interface ItemDetail extends ItemSummary {
  bodyContentLanguage?: BodyContentLanguage;
  /** The post with all its media; its text is the body. */
  x: XPostView | null;
  /** Selected, but its fact's seat is held by this report: marked 同新闻, without a reason of its own. */
  sameEvent?: { id: string; title: string } | null;
  readingMode: "full" | "summary-only";
  author: string | null;
  /** The article's own language (articles.language); the edition logic reads it. */
  language: string | null;
  /** Whitelisted HTML of the language shown; the other one is null. */
  body: { zh: string | null; original: string | null; zhKind: "translation" | "original" | null; complete: boolean } | null;
  outline: OutlineEntry[];
  relatedStories: StoryRef[];
  /** The topics the report belongs to. */
  topics: TopicLink[];
  /** Of its tags, each that is a topic's own (a direction's or a form's, or the tag shown for a company), with that topic's slug. */
  tagTopics: Record<string, string>;
  /** The first daily that carries it, while that issue lists it: the issue's key, and whether the issue leads with it. */
  daily: { key: string; lead: boolean } | null;
  indexable: boolean;
  /** Indexable, but its own text says no more than its summary: only Google is asked not to index it. */
  googleNoindex: boolean;
  markdownAvailable: boolean;
  group: GroupInfo | null;
  /** The event, with its digest and optional structured visual briefing when written. */
  story: (StoryRef & { digest?: string | null; brief?: StoryBrief | null }) | null;
  /** Official/first-party public X visuals of this same fact when the web report itself has no inline body. */
  factMedia?: FactMediaView | null;
  /**
   * The fact this report is evidence of, as analysis structured it. Its words are not translated:
   * `language` says which script they are in. `quote` is one short sentence of the report's own
   * evidence, never from a post the site does not show.
   */
  fact?: { subject: string | null; action: string | null; object: string | null; occurredAt: string | null; quote: string | null; language: "zh" | "en" } | null;
  /** The author is the news's own source (principal) or passes on someone else's (relayer); observers carry neither. */
  authorRole?: "principal" | "relayer" | null;
  /** An X post's counts as they were when the post was collected. */
  xCounts?: { views: number | null; favorite: number | null; retweet: number | null; reply: number | null; collectedAt: string } | null;
  /** The pages its summary names (mentions.ts). */
  mentions: MentionTarget[];
}

/** A fact's public reports under the list's filters: what "另外 N 家也报道了" opens. */
export interface GroupReport {
  editorialLanguage?: EditorialLanguage;
  contentLanguage?: ContentLanguage;
  id: string;
  title: string;
  summary?: string | null;
  source: SourceRef;
  timelineAt: string;
  originalUrl: string;
}

export interface GroupReportsResponse {
  factId: string;
  reports: GroupReport[];
}

// Hot ranking and stories

/** Home and hot-ranking faces show the same maximum number of editorial participants. */
export const HOT_FACE_LIMIT = 6;

export interface HotParticipant {
  name: string;
  kind: "editorial" | "signal";
  /** Only visible faces carry images: the source's icon or its latest collected X avatar (proxied). */
  iconUrl?: string | null;
  iconSrcSet?: string;
}


export interface HotEntryView {
  editorialLanguage?: EditorialLanguage;
  contentLanguage?: ContentLanguage;
  rank: number;
  story: StoryRef;
  heat: number;
  trend: "up" | "down" | "flat" | "new" | "unknown";
  trendPct: number | null;
  badges: Array<"surge" | "new" | "rising">;
  participantCount: number;
  sourceCount: number;
  sourceNames: string[];
  participants: HotParticipant[];
  /** Hourly heat over the 24 hours up to the ranking, oldest first; null where no comparable snapshot exists. */
  spark: Array<number | null>;
  /** A card excerpt of the story's AI digest, else its fact statement; full text is on the event page. */
  summary: string | null;
  /** The latest development, one line. */
  latest: string | null;
  /** A picture from the story's public reports (the representative first), for the leading cards. */
  cover: { url: string; srcSet?: string; width: number | null; height: number | null } | null;
}

export interface HotResponse {
  computedAt: string | null;
  windowHours: number;
  entries: HotEntryView[];
}

export interface HeatPoint {
  hour: string;
  heat: number;
  participants: number;
}

export interface StoryReportView {
  editorialLanguage?: EditorialLanguage;
  contentLanguage?: ContentLanguage;
  id: string;
  title: string;
  summary: string | null;
  source: SourceRef & { firstParty: boolean };
  /** The report's own address. The event page links here as well as to /items. */
  originalUrl: string;
  publishedAt: string;
  selected: boolean;
}

export interface StoryFactView {
  factId: string;
  title: string;
  firstReportAt: string;
  reportCount: number;
  representative: StoryReportView;
}

/**
 * An event page stands in Google search (and the XML sitemap) once its public reports come from this
 * many sources and it has a written digest (publication/scope.ts storyIndexCondition); its member
 * articles then yield to the event page at Google. Thinner multi-source events with a digest remain
 * indexable for other engines (STORY_DISCOVERY_MIN_SOURCES, googleNoindex: true).
 */
export const STORY_INDEX_MIN_SOURCES = 4;
export const STORY_DISCOVERY_MIN_SOURCES = 2;

export interface StoryDetail {
  /** Approved public additions supplied by the site's modules. */
  modules?: Record<string, unknown>;
  editorialLanguage?: EditorialLanguage;
  contentLanguage?: ContentLanguage;
  publicId: string;
  title: string;
  status: "active" | "watching" | "settled";
  reportCount: number;
  sourceCount: number;
  /** Search engines may index the page (STORY_DISCOVERY_MIN_SOURCES); the full discovery inventory follows this. */
  indexable: boolean;
  /** Indexable for other engines, but below Google's source floor (STORY_INDEX_MIN_SOURCES): googlebot noindex. */
  googleNoindex?: boolean;
  firstReportAt: string | null;
  latestAt: string | null;
  digest: string | null;
  brief?: StoryBrief | null;
  digestUpdatedAt: string | null;
  /** The story's own factual summary, when it has one. */
  summary: string | null;
  /** Without a digest or summary: the summary of the report the story started from. */
  excerpt: { text: string; sourceName: string } | null;
  latest: string | null;
  /** The current public report supplying latest; never inferred from an independently generated digest. */
  latestReport: { id: string } | null;
  whyHot: {
    participants48h: number;
    newParticipants6h: number;
    recentReports24h: number;
    observationComplete: boolean;
    rank: number | null;
  };
  developments: StoryFactView[];
  officialReports: StoryReportView[];
  timeline: StoryReportView[];
  /** Roundups and digests that list this event among others, newest first; not counted as its reports. */
  roundups: StoryReportView[];
  heat: HeatPoint[];
  related: Array<StoryRef & { relation: "storyline" | "related" }>;
  /** The topics its reports belong to, most reports first. */
  topics: TopicLink[];
  /** The pages its overview names (mentions.ts). */
  mentions: MentionTarget[];
}

// Reports (daily / weekly / monthly)

export type ReportKind = "daily" | "weekly" | "monthly";

/** What each kind of report is called. */
export const REPORT_NAMES: Record<ReportKind, string> = { daily: "日报", weekly: "周报", monthly: "月报" };

/** An issue's date as Chinese readers write and search it: "10月17日", "10月12日—18日" (or "9月28日—10月4日"), "2026年10月". */
export function reportDateLabel(kind: ReportKind, key: string): string {
  if (kind === "daily") return monthDay(key);
  if (kind === "monthly") return `${key.slice(0, 4)}年${Number(key.slice(5, 7))}月`;
  const { start, end } = isoWeekRange(key)!;
  return `${monthDay(start)}—${start.slice(5, 7) === end.slice(5, 7) ? `${Number(end.slice(8, 10))}日` : monthDay(end)}`;
}

export interface ReportCitation {
  itemId: string | null;
  title: string;
  summary: string | null;
  sourceName: string;
  sourceUrl: string;
  sourceIconUrl: string | null;
  sourceIconSrcSet?: string;
  firstParty: boolean;
  /** When the cited report was published, if it is still in the database. */
  publishedAt: string | null;
  /** False once the item was withdrawn; the citation then shows as removed. */
  available: boolean;
  /** A daily entry: other sources that reported the event by the issue's cutoff. */
  otherSources?: number;
  /** That event's page (publicId). */
  storyId?: string;
  /** A daily entry's other developments of the event, or reports of the launch merged into it: the first few it lists (titles only). */
  related?: ReportCitation[];
  /** A daily entry whose event an earlier daily covered: that issue's date. */
  followUp?: string;
  /** The cited item's own picture: its page's preview, or the first picture of its X post. */
  picture?: PreviewImage | null;
}

export interface ReportDetail {
  editorialLanguage?: EditorialLanguage;
  contentLanguage?: ContentLanguage;
  kind: ReportKind;
  key: string;
  /** The issue's place among the existing issues of its kind, oldest first ("第 N 期"). */
  issueNumber: number;
  title: string;
  windowStart: string;
  windowEnd: string;
  /** Stored issue calendar; historical reports use Asia/Shanghai. */
  reportTimeZone?: string;
  generatedAt: string;
  lead: { title: string; leadParagraph: string } | null;
  /** The still-public item the front page leads with (its headline links there). */
  leadItemId: string | null;
  overview: string | null;
  highlights: ReportCitation[];
  /** As edited: daily categories, weekly and monthly themes. */
  sections: Array<{ label: string; summary: string | null; items: ReportCitation[] }>;
  flashes: ReportCitation[];
  /**
   * The front page's picture: from the lead item (a daily's lead, a weekly or monthly's first highlight),
   * else from another public report of that event. Captioned with the story when it is not the lead's own.
   */
  cover: { url: string; srcSet?: string; width: number | null; height: number | null; caption: string | null } | null;
  metrics: Record<string, number>;
  readingMinutes: number;
  prev: string | null;
  next: string | null;
  /** The pages its paragraphs and summaries name (mentions.ts). */
  mentions: MentionTarget[];
}

export interface ReportIndexEntry {
  editorialLanguage?: EditorialLanguage;
  contentLanguage?: ContentLanguage;
  key: string;
  issueNumber: number;
  title: string | null;
  count: number;
}

export interface ReportIndexResponse {
  kind: ReportKind;
  items: ReportIndexEntry[];
}

/** The latest report page: its archive selector and the report in one request. */
export interface ReportLatestPage {
  index: ReportNavigationEntry[];
  report: ReportDetail | null;
}

/** A report's archive selector, or one month of the daily archive. */
export interface ReportNavigationResponse {
  items: ReportNavigationEntry[];
}

/** Site-wide facts for the web shell: the changelog red-dot anchor. */
export interface SiteMeta {
  changelogVersion: string;
}

/** One entry of the site's changelog (site/changelog.json), newest first. */
export interface ChangelogRelease {
  date: string;
  time: string;
  kind: "更新" | "优化" | "公告" | "下线";
  title: string;
  body: string[];
  /** The English form of title and body (the English edition of the site shows it). */
  en?: { title: string; body: string[] };
  /** A notice readers must act on: drawn in the warning red so it cannot be skimmed past. */
  urgent?: true;
  /** A major release's long form, drawn by the site's own drawing when it ships one; its shape is the site's. */
  feature?: unknown;
}

export interface ChangelogResponse {
  latestVersion: string;
  releases: ChangelogRelease[];
}

/**
 * The about page's contact codes (uploaded in the admin or shipped with the site; null when there is
 * none) and the maker's avatar through the image proxy.
 */
export interface SiteContact {
  wechatQr: string | null;
  feishuQr: string | null;
  makerAvatar: string | null;
}

/** Figures and samples for the about page (site-only; not part of v1). */
export interface SiteStats {
  /** Sources collected from now. */
  sources: number;
  /** Enabled sources by kind: x_search, rss, web_list, mp_account, json_list. */
  sourceKinds: Record<string, number>;
  /** Everything collected and not withdrawn, heat-only sources included. */
  items: number;
  selected: number;
  dailies: number;
  /** The last 24 hours: items found (heat-only sources included), and items that made 精选 (by their place on the timeline). */
  day: { collected: number; selected: number };
  /** Enabled sources in a daily shuffle, for the about page's river: one line per source. */
  sampleSources: Array<{ name: string; kind: string; heatOnly: boolean }>;
  /** The latest 精选, newest first. */
  latest: Array<{ id: string; title: string; source: string }>;
}

/** A reading page transfers one language; the canonical item retains both for exports. */
export interface SiteItemDetail extends Omit<ItemDetail, "x"> {
  bodyContentLanguage?: BodyContentLanguage;
  /** The post with all its media; its text is the body, and the post it quotes is set as that body is. */
  x: (Omit<XPostView, "text" | "translation" | "quoted"> & { quoted: QuotedPostView | null }) | null;
  hasTranslation: boolean;
  bodyLanguage: "zh" | "original";
  /** A web report's preview picture, where the page shows no body picture of its own. */
  cover?: PreviewImage | null;
}

export interface StoryFollowup {
  factId: string;
  representative: { id: string; title: string; source: { name: string }; timelineAt: string };
}
export interface StoryFollowupsResponse { items: StoryFollowup[]; more: boolean }

/** The news just before an article: what its page leads on to. */
export interface EarlierItemResponse { item: Pick<GroupReport, "id" | "title" | "timelineAt" | "editorialLanguage" | "contentLanguage"> | null }

/**
 * A starred item as the site can show it now (/api/site/items/availability, keyed by id). Stars keep the
 * source name of the day they were saved; a public item also brings the name shown today.
 */
export interface ItemAvailability {
  status: "public" | "summary-only" | "unavailable";
  sourceName?: string;
  category?: CategoryKey | null;
  /**
   * The item's event and when each of its other selected developments first appeared, newest first
   * (at most 20), so the saved page can count the ones that came after the star.
   */
  story?: { id: string; developments: string[] };
}

/** An issue in the archive and the calendar, numbered in its whole series; closed daily months omit their titles. */
export interface ReportNavigationEntry { key: string; issueNumber: number; title?: string | null; count?: number }

// Topics

export type TopicGroupKey = "company" | "field" | "genre";

export interface TopicGroup {
  key: TopicGroupKey;
  name: string;
  blurb: string;
}

export interface TopicLink {
  slug: string;
  name: string;
}

/** A mark drawn beside a name: its logo, or a monogram when there is none. */
export interface Brand {
  /** Site-relative logo path, or null when only a monogram is available. */
  src: string | null;
  monogram: string;
  /** Raster marks get a light backing plate in dark mode. */
  raster: boolean;
  /** An app icon: its own tile, drawn edge to edge. */
  fill?: boolean;
}

export interface TopicSummary extends TopicLink {
  group: TopicGroupKey;
  definition: string;
  /** Companies: their logo mark where the site has one, else their initial. */
  brand: Brand | null;
  /** Selected reports, one per fact (as v1 and RSS count the selected set). */
  total: number;
  /** Of those, in the last 30 days. */
  recent: number;
  /** Enough content to be listed and indexed. */
  indexable: boolean;
  /** The newest selected report. */
  latest: { title: string; at: string } | null;
}

export interface TopicsResponse {
  groups: TopicGroup[];
  topics: TopicSummary[];
}

/** Latest signed essay offered in bottom-of-page recirculation; path is locale-neutral (/essays/<slug>). */
export interface NextReadEssay {
  path: string;
  title: string;
  kicker?: string;
}

/** Phone search only needs links, not the topic pages or full hot ranking. */
/** What to read next at the end of a story or an item: the latest daily, the head of the hot ranking, and the latest signed essay. */
export interface NextReads {
  daily: ReportIndexEntry | null;
  hot: Array<{ rank: number; title: string; storyPublicId: string }>;
  essay?: NextReadEssay | null;
}

export interface SearchSuggestions {
  topics: Array<TopicLink & { group: TopicGroupKey }>;
  hot: Array<{ rank: number; title: string; to: string }>;
}

export interface TopicPage {
  topic: TopicSummary & { groupName: string; /** Every listed report, selected or not. */ poolTotal: number };
  /** The site's modules' parts of the page, under their names; each module's web part draws its own. */
  modules: Record<string, unknown>;
  items: FeedItemSummary[];
  page: number;
  pageCount: number;
  pageSize: number;
}
