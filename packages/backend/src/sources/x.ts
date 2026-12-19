// X accounts via SocialData search, newest first. Verified publishers include their own thread
// continuations; other replies stay excluded. Plain accounts share length-bounded search shards.
import { marked } from "marked";
import { getUserProfile, getUserTweets, searchTweets, tweetMedia, tweetText, type SdArticle, type SdArticleImage, type SdTweet } from "../providers/socialdata.ts";
import { shownAddress } from "@aihot/contracts/addresses";
import { escHtml, sanitizeBody } from "../content/sanitize.ts";
import { X_ARTICLE_LINK } from "../content/posts.ts";
import { ProviderRejectedError } from "../providers/receipts.ts";
import type { XPostData } from "../content/materials.ts";
import { sha256 } from "../lib/ids.ts";
import { isXVideoUrl } from "../lib/video-url.ts";
import { FetchError, type Candidate, type SourceRow } from "./types.ts";
import { xHandle } from "./account.ts";

/** Scheduled SocialData searches stay off; X posts arrive through POST /api/ingest/items. Off unless set to true. */
export function xPushOnly(): boolean {
  return process.env.X_PUSH_ONLY === "true";
}

function avatar(url: string | null | undefined): string | null {
  // Larger avatar than the default 48px thumbnail.
  return url ? url.replace("_normal.", "_bigger.") : null;
}

export function toXPost(t: SdTweet): XPostData {
  const q = t.quoted_status ?? null;
  return {
    tweetId: t.id_str,
    authorName: t.user.name,
    handle: t.user.screen_name,
    avatarUrl: avatar(t.user.profile_image_url_https),
    text: tweetText(t),
    lang: t.lang ?? null,
    replyTo: t.in_reply_to_status_id_str ?? null,
    media: tweetMedia(t),
    quoted: q
      ? { authorName: q.user.name, handle: q.user.screen_name, text: tweetText(q), url: `https://x.com/${q.user.screen_name}/status/${q.id_str}`, media: tweetMedia(q) }
      : null,
  };
}


/** The post links an X Article (long-form text posted on X): its body is fetched before judging. */
export function linksXArticle(text: string | null | undefined): boolean {
  return new RegExp(X_ARTICLE_LINK.source, "i").test(text ?? "");
}

/** Nothing but the article's link: without the article there is nothing to judge (under 30 characters left). */
export function onlyXArticleLink(text: string | null | undefined): boolean {
  return linksXArticle(text) && (text ?? "").replace(X_ARTICLE_LINK, "").trim().length < 30;
}

/**
 * An X Article as plain text with Markdown-like headings, quotes and list marks, for judging and writing
 * (media blocks are left out), and as the page shows it (`html`, xArticleHtml).
 */
export function xArticleText(article: SdArticle, postUrl: string): { title: string; text: string; html: string | null } | null {
  const lines: string[] = [];
  for (const b of article.content_state?.blocks ?? []) {
    const text = (b.text ?? "").trim();
    if (!text || b.type === "atomic") continue;
    const mark = { "header-one": "# ", "header-two": "## ", "header-three": "### ", blockquote: "> ", "unordered-list-item": "- ", "ordered-list-item": "1. " }[b.type ?? ""] ?? "";
    lines.push(mark + text);
  }
  const text = lines.join("\n\n").trim();
  return text ? { title: (article.title ?? "").trim(), text, html: xArticleHtml(article, postUrl) } : null;
}

type ArticleBlock = NonNullable<NonNullable<SdArticle["content_state"]>["blocks"]>[number];
type ArticleEntity = { type?: string; data?: any };

const STYLE_TAGS: Record<string, string> = { Bold: "strong", Italic: "em", Strikethrough: "del" };
const HEADING_TAGS: Record<string, string> = { "header-one": "h2", "header-two": "h3", "header-three": "h4" };

/** A block's words with its bold, italic and struck-through ranges and its links (ranges count characters). */
function articleInline(block: ArticleBlock, entities: Map<string, ArticleEntity>): string {
  const chars = Array.from(block.text ?? "");
  const marks = chars.map(() => ({ tags: [] as string[], href: null as string | null }));
  for (const r of block.inlineStyleRanges ?? []) {
    const tag = STYLE_TAGS[r.style ?? ""];
    for (let i = Math.max(0, r.offset); tag && i < Math.min(chars.length, r.offset + r.length); i++) if (!marks[i]!.tags.includes(tag)) marks[i]!.tags.push(tag);
  }
  for (const r of block.entityRanges ?? []) {
    const entity = entities.get(String(r.key));
    const url = entity?.type === "LINK" ? entity.data?.url : null;
    if (typeof url !== "string" || !/^https?:\/\//i.test(url)) continue;
    for (let i = Math.max(0, r.offset); i < Math.min(chars.length, r.offset + r.length); i++) marks[i]!.href = url;
  }
  const styled = (from: number, to: number) => {
    let out = "";
    for (let i = from; i < to;) {
      const key = [...marks[i]!.tags].sort().join();
      let j = i + 1;
      while (j < to && [...marks[j]!.tags].sort().join() === key) j++;
      let text = escHtml(chars.slice(i, j).join("")).replace(/\n/g, "<br>");
      for (const tag of ["del", "em", "strong"]) if (marks[i]!.tags.includes(tag)) text = `<${tag}>${text}</${tag}>`;
      out += text;
      i = j;
    }
    return out;
  };
  let html = "";
  for (let i = 0; i < chars.length;) {
    let j = i + 1;
    while (j < chars.length && marks[j]!.href === marks[i]!.href) j++;
    html += marks[i]!.href ? `<a href="${escHtml(marks[i]!.href!)}">${styled(i, j)}</a>` : styled(i, j);
    i = j;
  }
  return html;
}

/**
 * An X Article as its page shows it, from the blocks X sent: the cover, headings, paragraphs with their
 * emphasis and links, lists, quotes, pictures, dividers, tables and code (MARKDOWN blocks), and embedded
 * posts as links. Inline videos keep a playable X rendition when supplied, with the original post as a fallback.
 */
export function xArticleHtml(article: SdArticle, postUrl: string): string | null {
  const blocks = article.content_state?.blocks ?? [];
  const map = article.content_state?.entityMap ?? [];
  const entities = new Map<string, ArticleEntity>(Array.isArray(map) ? map.map((e) => [String(e.key), e.value]) : Object.entries(map));
  const media = new Map((article.media_entities ?? []).map((m) => [String(m.media_id), m.media_info]));
  const size = (image: SdArticleImage | undefined) => image?.original_img_width && image.original_img_height
    ? ` width="${image.original_img_width}" height="${image.original_img_height}"` : "";
  const picture = (image: SdArticleImage | undefined) => image?.original_img_url
    ? `<img src="${escHtml(image.original_img_url)}"${size(image)} alt="">` : "";
  const original = escHtml(postUrl);
  const parts: string[] = [];
  if (article.cover_url) parts.push(`<figure>${picture({ original_img_url: article.cover_url })}</figure>`);
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!;
    const type = block.type ?? "unstyled";
    if (type === "unordered-list-item" || type === "ordered-list-item") {
      const items: string[] = [];
      for (; i < blocks.length && blocks[i]!.type === type; i++) if ((blocks[i]!.text ?? "").trim()) items.push(`<li>${articleInline(blocks[i]!, entities)}</li>`);
      i--;
      const tag = type === "ordered-list-item" ? "ol" : "ul";
      if (items.length) parts.push(`<${tag}>${items.join("")}</${tag}>`);
    } else if (type === "atomic") {
      for (const range of block.entityRanges ?? []) {
        const entity = entities.get(String(range.key));
        if (entity?.type === "MEDIA") {
          for (const item of entity.data?.mediaItems ?? []) {
            const info = media.get(String(item?.mediaId));
            if (info?.original_img_url) {
              parts.push(`<figure>${picture(info)}</figure>`);
            } else if (info?.preview_image || info?.variants?.length) {
              // The 832 kb/s rendition of the reported demos was 724px wide, close to the reading column.
              const mp4 = (info.variants ?? []).filter((v) => v.content_type === "video/mp4" && typeof v.url === "string" && isXVideoUrl(v.url))
                .sort((a, b) => (a.bit_rate ?? 0) - (b.bit_rate ?? 0));
              const src = (mp4.findLast((v) => (v.bit_rate ?? 0) <= 832_000) ?? mp4[0])?.url;
              const preview = info.preview_image;
              const poster = preview?.original_img_url ? ` poster="${escHtml(preview.original_img_url)}"` : "";
              const label = "在 X 查看原视频";
              parts.push(src
                ? `<figure><video src="${escHtml(src)}"${poster}${size(preview)}></video><a href="${original}">${label}</a></figure>`
                : `<figure><a href="${original}">${picture(preview)}${label}</a></figure>`);
            }
          }
        } else if (entity?.type === "DIVIDER") {
          parts.push("<hr>");
        } else if (entity?.type === "TWEET" && /^\d+$/.test(String(entity.data?.tweetId ?? ""))) {
          const url = `https://x.com/i/status/${entity.data.tweetId}`;
          parts.push(`<p><a href="${url}">${escHtml(shownAddress(url))}</a></p>`);
        } else if (entity?.type === "MARKDOWN" && typeof entity.data?.markdown === "string") {
          parts.push(marked.parse(entity.data.markdown, { async: false, gfm: true }));
        }
      }
    } else if ((block.text ?? "").trim()) {
      const words = articleInline(block, entities);
      const heading = HEADING_TAGS[type];
      parts.push(heading ? `<${heading}>${words}</${heading}>` : type === "blockquote" ? `<blockquote><p>${words}</p></blockquote>` : `<p>${words}</p>`);
    }
  }
  return sanitizeBody(parts.join("")) || null;
}

/** The stored X Article block: a Markdown heading plus the text, as extraction writes it onto the post. */
export function xArticleBlock(article: { title?: string | null; text?: string | null } | null | undefined): string {
  if (!article) return "";
  return [article.title ? `# ${article.title}` : "", article.text ?? ""].filter(Boolean).join("\n\n");
}

/** A post that is only the article link takes the article's title; any other post keeps its own. */
export function titleForXArticle(title: string, postText: string | null | undefined, article: { title?: string | null }): string {
  return article.title && onlyXArticleLink(postText) ? article.title : title;
}

export interface XCounts {
  favorite?: number | null;
  retweet?: number | null;
  reply?: number | null;
  views?: number | null;
}

/**
 * The same candidate the SocialData collector stores. `reply` is kept only for a push: the paid search
 * records likes, reposts and views, and a pushed post adds replies beside them.
 */
export function candidateFromXPost(post: XPostData, publishedAt: Date | null, counts: XCounts, opts?: { reply?: boolean }): Candidate {
  const firstLine = post.text.split("\n").find((l) => l.trim()) ?? post.text;
  const raw = opts?.reply
    ? { favorite: counts.favorite ?? null, retweet: counts.retweet ?? null, reply: counts.reply ?? null, views: counts.views ?? null }
    : { favorite: counts.favorite ?? null, retweet: counts.retweet ?? null, views: counts.views ?? null };
  return {
    url: `https://x.com/${post.handle}/status/${post.tweetId}`,
    identityKey: `x:${post.tweetId}`,
    title: firstLine.length > 140 ? `${firstLine.slice(0, 137)}...` : firstLine,
    author: post.handle,
    language: post.lang ?? null,
    publishedAt,
    bodyText: [post.text, post.quoted ? `\n\n【引用 @${post.quoted.handle}】${post.quoted.text}` : ""].join("").trim(),
    // A linked X Article is the post's real body: extraction fetches it (jobs/content.ts route).
    bodyStatus: linksXArticle(post.text) ? "pending" : "ok",
    xPost: post,
    media: post.media ?? [],
    raw,
  };
}

/** Fields a pusher already normalised, turned into the post block the collector stores. */
export function xPostFromFields(input: {
  tweetId: string;
  handle: string;
  authorName: string;
  avatarUrl?: string | null;
  text: string;
  lang?: string | null;
  replyTo?: string | null;
  media?: XPostData["media"];
  quoted?: XPostData["quoted"];
}): XPostData {
  return {
    tweetId: input.tweetId,
    authorName: input.authorName,
    handle: input.handle,
    avatarUrl: avatar(input.avatarUrl),
    text: input.text,
    lang: input.lang ?? null,
    replyTo: input.replyTo ?? null,
    media: input.media ?? [],
    quoted: input.quoted ?? null,
  };
}

/** Attach a pushed X Article the way extraction would, so judging never goes back to SocialData for it. */
export function withPushedArticle(candidate: Candidate, article: { title?: string | null; text: string }): Candidate {
  const stored = { title: (article.title ?? "").trim(), text: article.text.trim() };
  return {
    ...candidate,
    title: titleForXArticle(candidate.title, candidate.xPost?.text, stored),
    bodyText: [candidate.bodyText ?? "", xArticleBlock(stored)].filter(Boolean).join("\n\n"),
    bodyStatus: "ok",
    xArticle: stored,
  };
}

export function tweetToCandidate(t: SdTweet): Candidate {
  return candidateFromXPost(toXPost(t), new Date(t.tweet_created_at), {
    favorite: t.favorite_count ?? null,
    retweet: t.retweet_count ?? null,
    views: t.views_count ?? null,
  });
}

/** Half-hour receipt window: a retried fetch in the same window reuses the paid response. */
function windowKey(now = Date.now()): string {
  return new Date(Math.floor(now / 1_800_000) * 1_800_000).toISOString();
}

/** Pages of new posts read per run after a watermark; a longer search continues in later runs. */
const MAX_PAGES = 10;
/** Pages per run spent on older stretches left over from earlier runs. */
const MAX_BACKLOG_PAGES = 10;
/** Stretches kept per source; beyond this the oldest is given up and reported. */
const MAX_BACKLOG = 5;
/**
 * How long a stretch left over stays worth reading. A run reads ten of its pages, so a search still not
 * caught up after days is stuck (or its accounts moved between shards); what is left in it is older than
 * the site's archive window anyway, and every further page buys posts that are already stored.
 */
const MAX_BACKLOG_AGE_MS = 3 * 86_400_000;
/** The oldest instant a post id can name (the id scheme starts 2010-11-04); an invented id names none. */
const ID_TIME_FLOOR_MS = Date.parse("2011-01-01T00:00:00Z");

/** Where a newest-first search stopped at the page limit: the same query continues from `next`. */
export interface XBacklog {
  query: string;
  next: string;
  /** When it was first left over; missing from cursors kept before this was recorded. */
  at?: string;
}

/** When a stretch was left over: its recorded creation, else the instant its since_id names. */
function stretchSince(stretch: XBacklog): number | null {
  const recorded = Date.parse(stretch.at ?? "");
  if (Number.isFinite(recorded)) return recorded;
  const sinceId = /since_id:(\d+)/.exec(stretch.query)?.[1];
  if (!sinceId) return null;
  const instant = Number((BigInt(sinceId) >> 22n) + 1288834974657n);
  return instant >= ID_TIME_FLOOR_MS ? instant : null;
}

export interface XRead {
  tweets: SdTweet[];
  /** Paid search pages whose business effects must be committed before their receipts complete. */
  receiptIds: number[];
  lastId: string | null;
  /** Stretches still to read, oldest first (kept in the source cursor). */
  backlog: XBacklog[];
  pages: number;
  /** The new-post search stopped at the page limit; the rest joined the backlog. */
  truncated: boolean;
  backlogPages: number;
  /** Stretches given up (too many, too old, or the provider refused to continue one): posts in them may be missing. */
  dropped: number;
}

export interface XFetch extends Omit<XRead, "tweets"> {
  candidates: Candidate[];
  via?: "search" | "user_timeline";
  userId?: string | null;
}

/** Server-side 5xx outage on SocialData /twitter/search where /twitter/user/{id}/tweets can still serve posts. */
export function isXSearchOutage(error: unknown): boolean {
  return error instanceof ProviderRejectedError && error.retryable && error.status !== null && error.status >= 500;
}

/** Cached numeric user id for the source's current handle, avoiding repeated profile lookups during fallback. */
export function cachedXUserId(cursor: Record<string, unknown> | null | undefined, handle: string): string | null {
  const user = cursor?.xUser as { id?: unknown; handle?: unknown } | undefined;
  if (typeof user?.id === "string" && /^\d+$/.test(user.id) && typeof user.handle === "string" && user.handle.toLowerCase() === handle.toLowerCase()) {
    return user.id;
  }
  return null;
}

/** Extract a valid numeric user id for `handle` from already-fetched tweets (free cache for future fallbacks). */
export function xUserIdFromTweets(tweets: readonly SdTweet[], handle: string): string | null {
  const lower = handle.toLowerCase();
  for (const t of tweets) {
    if (t.user.screen_name.toLowerCase() === lower && typeof t.user.id_str === "string" && /^\d+$/.test(t.user.id_str)) {
      return t.user.id_str;
    }
  }
  return null;
}

/**
 * Fallback read for a plain handle account via /twitter/user/{id}/tweets when /twitter/search returns 5xx.
 * Reads one recent timeline page (~15–20 posts), filters retweets, replies (keeping self-threads for verified
 * publishers), and posts at or below `lastId` (handling pinned/unsorted tweets).
 */
export async function readXUserTimeline(
  source: Pick<SourceRow, "id" | "config" | "cursor">,
  opts: { lastId: string | null; window?: string },
): Promise<{ tweets: SdTweet[]; receiptIds: number[]; lastId: string | null; userId: string | null; pages: number }> {
  const handle = SHARDABLE.test(String(source.config.query ?? "")) ? xHandle(source.config) : null;
  if (!handle) throw new FetchError("timeline fallback requires a plain handle query");
  const receiptIds: number[] = [];
  let userId = cachedXUserId(source.cursor, handle);
  if (!userId) {
    const profile = await getUserProfile(handle, { purpose: "source_user", subject: `source:${source.id}` });
    if (!profile) return { tweets: [], receiptIds, lastId: opts.lastId, userId: null, pages: 0 };
    receiptIds.push(profile.receiptId);
    userId = profile.id_str;
  }
  const page = await getUserTweets(userId, { purpose: "source_fetch", subject: `source:${source.id}`, window: opts.window ?? windowKey() });
  receiptIds.push(page.receiptId);
  const lower = handle.toLowerCase();
  const allowSelfThreads = selfThreadHandle(source) !== null;
  const floor = opts.lastId ? BigInt(opts.lastId) : null;
  const seen = new Set<string>();
  const tweets = page.tweets.filter((t) => {
    if (t.retweeted_status) return false;
    if (t.user.screen_name.toLowerCase() !== lower) return false;
    if (floor !== null && BigInt(t.id_str) <= floor) return false;
    if (t.in_reply_to_status_id_str) {
      if (!allowSelfThreads || t.in_reply_to_screen_name?.toLowerCase() !== lower) return false;
    }
    if (seen.has(t.id_str)) return false;
    seen.add(t.id_str);
    return true;
  });
  const maxId = tweets.reduce<string | null>((m, t) => (m === null || BigInt(t.id_str) > BigInt(m) ? t.id_str : m), opts.lastId);
  return { tweets, receiptIds, lastId: maxId, userId, pages: 1 };
}

/**
 * New posts since the watermark. The search is bounded by since_id, so every further page holds older
 * posts that are still new to us. A search longer than one run's pages (a long outage) moves the
 * watermark to the newest post and keeps its position; later runs read on from there until it reaches
 * the old watermark, so nothing in between is skipped. Without a watermark (a source's very first
 * fetch) one page is read: its import is bounded anyway.
 */
export async function readXSearch(base: string | readonly string[], opts: { lastId: string | null; backlog: XBacklog[]; subject: string; type?: "Latest" | "Top" }): Promise<XRead> {
  const { lastId } = opts;
  const bases = (typeof base === "string" ? [base] : base).filter(Boolean);
  // One stretch per query, and none left over for days. A shard's stretches travel with its accounts, so
  // regrouping can leave copies of the same query at different positions in several shards, each of them
  // buying the same pages again; a stretch the page limit never catches up with only buys archived posts.
  let dropped = 0;
  const stretches = new Set<string>();
  const now = Date.now();
  const backlog = opts.backlog
    .filter((b) => {
      if (stretches.has(b.query)) return false;
      stretches.add(b.query);
      const since = stretchSince(b);
      if (since !== null && now - since > MAX_BACKLOG_AGE_MS) {
        dropped += 1;
        return false;
      }
      return true;
    })
    .map((b) => ({ ...b }));
  const window = windowKey();
  const search = (query: string, cursor: string | null) =>
    searchTweets(query, { purpose: "source_fetch", subject: opts.subject, window, type: opts.type ?? "Latest", cursor });
  const all: SdTweet[] = [];
  const receiptIds = new Set<number>();
  let pages = 0;
  let truncated = false;
  for (const part of bases) {
    const query = lastId ? `${part} since_id:${lastId}` : part;
    let cursor: string | null = null;
    let queryPages = 0;
    for (;;) {
      let res: Awaited<ReturnType<typeof search>>;
      try {
        res = await search(query, cursor);
      } catch (error) {
        // A later page failing keeps the pages already read; the search goes on from there next run.
        if (!cursor) throw error;
        truncated = true;
        backlog.push({ query, next: cursor, at: new Date().toISOString() });
        break;
      }
      pages += 1;
      queryPages += 1;
      receiptIds.add(res.receiptId);
      all.push(...res.tweets);
      if (!lastId || !res.nextCursor || res.tweets.length === 0) break;
      if (queryPages >= MAX_PAGES) {
        truncated = true;
        backlog.push({ query, next: res.nextCursor, at: new Date().toISOString() });
        break;
      }
      cursor = res.nextCursor;
    }
  }

  // Older stretches, oldest first. Budget, account or passing trouble leaves them for the next run; a
  // position the provider refuses as a bad request (an expired cursor) is given up.
  while (backlog.length > MAX_BACKLOG) {
    backlog.shift();
    dropped += 1;
  }
  let backlogPages = 0;
  while (backlog.length > 0 && backlogPages < MAX_BACKLOG_PAGES) {
    const stretch = backlog[0]!;
    let res: Awaited<ReturnType<typeof search>>;
    try {
      res = await search(stretch.query, stretch.next);
    } catch (error) {
      if (error instanceof ProviderRejectedError && (error.status === 400 || error.status === 422)) {
        backlog.shift();
        dropped += 1;
        continue;
      }
      break;
    }
    backlogPages += 1;
    receiptIds.add(res.receiptId);
    all.push(...res.tweets);
    if (!res.nextCursor || res.tweets.length === 0) backlog.shift();
    else stretch.next = res.nextCursor;
  }

  const seen = new Set<string>();
  const tweets = all.filter((t) => !t.retweeted_status && !seen.has(t.id_str) && !!seen.add(t.id_str));
  const maxId = tweets.reduce<string | null>((m, t) => (m === null || BigInt(t.id_str) > BigInt(m) ? t.id_str : m), lastId);
  return { tweets, receiptIds: [...receiptIds], lastId: maxId, backlog, pages, truncated, backlogPages, dropped };
}

/**
 * One account's own search (its first fetch, a query of its own, or a manual run from the admin), from
 * its watermark or from an earlier post (`since`). Verified publishers run top-level posts and own
 * self-thread continuations as separate queries: X's search parser drops `-filter:replies` when combined
 * with `filter:self_threads` in an OR clause.
 */
export async function fetchXSearch(source: SourceRow, since?: string): Promise<XFetch> {
  const handle = selfThreadHandle(source);
  const plainHandle = SHARDABLE.test(String(source.config.query ?? "")) ? xHandle(source.config) : null;
  const bases = handle
    ? [`from:${handle} -filter:replies`, `from:${handle} filter:self_threads`]
    : [String(source.config.query ?? "")];
  if (!bases[0]) throw new FetchError("query missing");
  const lastId = since ?? source.cursor?.lastTweetId ?? null;
  try {
    const { tweets, ...read } = await readXSearch(bases, {
      lastId,
      backlog: Array.isArray(source.cursor?.xBacklog) ? source.cursor.xBacklog : [],
      subject: `source:${source.id}`,
      type: source.config.searchType ?? "Latest",
    });
    return {
      candidates: tweets.map(tweetToCandidate),
      ...read,
      via: "search",
      userId: plainHandle ? xUserIdFromTweets(tweets, plainHandle) : null,
    };
  } catch (error) {
    if (!isXSearchOutage(error) || !plainHandle) throw error;
    try {
      const tl = await readXUserTimeline(source, { lastId });
      return {
        candidates: tl.tweets.map(tweetToCandidate),
        receiptIds: tl.receiptIds,
        lastId: tl.lastId,
        backlog: Array.isArray(source.cursor?.xBacklog) ? source.cursor.xBacklog : [],
        pages: tl.pages,
        truncated: false,
        backlogPages: 0,
        dropped: 0,
        via: "user_timeline",
        userId: tl.userId,
      };
    } catch (fallbackError) {
      if (fallbackError instanceof ProviderRejectedError && fallbackError.retryable) throw error;
      throw fallbackError;
    }
  }
}

// Shards: plain account queries read together. One search per account overran the SocialData budget on
// production's first day (2026-09-28).

/** A query that can share a search: exactly "from:handle -filter:replies", newest first. */
const SHARDABLE = /^from:[A-Za-z0-9_]{1,15} -filter:replies$/i;
/** The same test in SQL, for the schedulers. */
export const SHARDABLE_SQL = "^from:[A-Za-z0-9_]{1,15} -filter:replies$";
/** SocialData refuses queries over 512 characters; the since_id watermark takes about 30 of them. */
const SHARD_QUERY_MAX = 470;
const SHARD_MAX_ACCOUNTS = 24;

/** The account a source reads, when it can share a search: a plain query and a watermark already set. */
export function shardHandle(s: Pick<SourceRow, "kind" | "config" | "cursor">): string | null {
  if (s.kind !== "x_search" || (s.config.searchType ?? "Latest") !== "Latest" || !s.cursor?.lastTweetId) return null;
  return SHARDABLE.test(String(s.config.query ?? "")) ? xHandle(s.config) : null;
}

/** Verified publisher identity permits its own announcement thread, not conversations with others. */
export function selfThreadHandle(s: Pick<SourceRow, "config">): string | null {
  if (s.config.publisherRole !== "organization" && s.config.publisherRole !== "person") return null;
  return SHARDABLE.test(String(s.config.query ?? "")) ? xHandle(s.config) : null;
}

export function shardQuery(handles: string[]): string {
  return `(${handles.map((h) => `from:${h}`).join(" OR ")}) -filter:replies`;
}

export function selfThreadQuery(handles: string[]): string {
  return `(${handles.map((h) => `from:${h}`).join(" OR ")}) filter:self_threads`;
}

/** Separate top-level and self-thread queries so X's parser never lets filter:self_threads suppress -filter:replies. */
export function shardQueries(handles: string[], selfThreads: string[] = []): string[] {
  const own = handles.filter((h) => selfThreads.includes(h));
  return own.length ? [shardQuery(handles), selfThreadQuery(own)] : [shardQuery(handles)];
}

export interface XShard {
  key: string;
  mode: string;
  sourceIds: string[];
}

/**
 * Accounts that can share a search, per participation mode, in a stable order (by source id) and
 * packed into queries under the length limit. The same sources give the same shards, so a shard's
 * accounts stay together between runs; a source added or removed shifts only the shards after it.
 */
export function planXShards(sources: Array<Pick<SourceRow, "id" | "kind" | "config" | "cursor" | "participation_mode">>): XShard[] {
  const byMode = new Map<string, Array<{ id: string; handle: string; selfThread: boolean }>>();
  for (const s of sources) {
    const handle = shardHandle(s);
    if (handle) byMode.set(s.participation_mode, [...(byMode.get(s.participation_mode) ?? []), { id: s.id, handle, selfThread: !!selfThreadHandle(s) }]);
  }
  const shards: XShard[] = [];
  for (const [mode, list] of [...byMode].sort(([a], [b]) => a.localeCompare(b))) {
    list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    let current: typeof list = [];
    const close = () => {
      if (current.length) shards.push({ mode, sourceIds: current.map((c) => c.id), key: `${mode}:${sha256(current.map((c) => c.id).join(",")).slice(0, 12)}` });
      current = [];
    };
    for (const s of list) {
      const next = [...current, s];
      const maxLen = Math.max(...shardQueries(next.map((c) => c.handle), next.filter((c) => c.selfThread).map((c) => c.handle)).map((q) => q.length));
      if (current.length >= SHARD_MAX_ACCOUNTS || maxLen > SHARD_QUERY_MAX) close();
      current.push(s);
    }
    close();
  }
  return shards;
}
