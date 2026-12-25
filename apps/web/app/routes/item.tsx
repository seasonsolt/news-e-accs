import { shareOrCopy } from "../features/item/share.ts";
import { hasAlternateEdition } from "../lib/edition-meta.server";
import { contentHtmlLanguage, bodyLocale } from "../lib/content-language";
import { localePath } from "../lib/locale";
import { Link, useNavigate } from "../lib/navigation";
import { ContentLanguage } from "../components/ContentLanguage";
import { localeFromMatches, translate, Text, useTranslate, useLocale } from "../lib/i18n";
import { ITEM_COPY, SITE, withSubject } from "@aihot/site";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { useLoaderData } from "react-router";
import type { Route } from "./+types/item";
import { REPORT_NAMES, reportDateLabel, type EarlierItemResponse, type NextReads as Reads, type SiteItemDetail } from "@aihot/contracts/site";
import { linkMentions } from "@aihot/contracts/mentions";
import { apiGet, cachedPage, loadOr404 } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { breadcrumbLd, newsArticleLd, pageMeta, siteUrl, titled } from "../lib/seo";
import { beijingDate } from "@aihot/contracts/time";
import { markRead } from "../lib/local-state";
import { measureOf } from "../lib/measure";
import { outboundLink } from "../lib/engagement";
import { shownScore } from "../components/ui/Score";
import { PillTabs } from "../components/ui/Tabs";
import { Menu, MenuItem } from "../components/ui/Menu";
import { StarPill } from "../features/feed/parts";
import { ItemSources } from "../features/item/ItemSources";
import { withoutShortLinks } from "../features/item/post-links";
import { ArticleBody } from "../features/item/ArticleBody";
import { scrollBehavior, useCurrentSection } from "../lib/motion";
import { markBack } from "../components/shell/transitions";
import { useContainedScroll } from "../components/ui/Page";
import { copyText } from "../lib/clipboard";
import { loadFollowups } from "../features/item/followups.server";
import { StoryFollowups } from "../features/item/StoryFollowups";
import { ItemComparisons, ItemNumbers } from "../features/item/ItemFigures";
import { headlineRuns } from "../features/item/headline";
import { pageLight } from "../features/sky/light";
import { EarlierSky, Headline, SkyTime, StorySky } from "../features/item/StorySky";
import { AuthorRole, firstSentence, StoryDigest, XCountsLine } from "../features/item/StoryText";
import { MediaGallery } from "../features/item/MediaGallery";
import { QuotedPost } from "../features/item/QuotedPost";
import { IconArrowLeft, IconArrowUpRight, IconCheck, IconCopy, IconDownload, IconExternal, IconImage, IconList, IconMenu, IconShare } from "../components/icons";
import { OutlineSheet } from "../components/ui/OutlineSheet";
import { ActionsSheet, type ActionRow } from "../features/item/ReaderTools";
import { ReadingGear } from "../features/art/ReadingGear";
import { CATEGORIES } from "@aihot/industry/taxonomy";
import type { CategoryKey } from "@aihot/contracts/taxonomy";
import { EditionGuide, NextReads } from "../components/NextReads";
import { SubscribeCta } from "../features/subscribe/SubscribeCta";
import { MentionText } from "../components/ui/MentionText";
import "../features/item/item-page.css";

export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

const PosterSheet = lazy(() => import("../features/item/PosterSheet"));

export async function loader({ params, request }: Route.LoaderArgs) {
  // What to read next is optional: the page renders without it.
  const next = apiGet<Reads>("/api/site/next-reads", { request, signal: request.signal }).catch(() => null);
  const before = apiGet<EarlierItemResponse>(`/api/site/items/${encodeURIComponent(params.id)}/earlier`, { request, signal: request.signal }).then((r) => r.item).catch(() => null);
  const item = await loadOr404<SiteItemDetail>(`/api/site/items/${encodeURIComponent(params.id)}`, { request, signal: request.signal });
  const [alternateEdition, nextReads, followups, earlier] = await Promise.all([hasAlternateEdition(`/api/site/items/${encodeURIComponent(params.id)}`, item, request), next, loadFollowups(item, request), before]);
  return cachedPage(600, { item, alternateEdition, nextReads, followups, earlier: earlier && { item: earlier, headline: headlineRuns(earlier.title) }, headline: headlineRuns(item.title) });
}

export function meta({ matches, loaderData, location }: Route.MetaArgs) {
  if (!loaderData) return [{ title: titled(translate(localeFromMatches(matches ?? []), "内容不存在")) }, { name: "robots", content: "noindex" }];
  const { item } = loaderData;
  return pageMeta({
    content: item,
    alternates: loaderData.alternateEdition,
    title: item.title,
    description: item.summary ?? undefined,
    path: location.pathname,
    image: `/og/items/${item.id}.png`,
    type: "article",
    publishedTime: item.publishedAt ?? item.discoveredAt,
    noindex: !item.indexable,
    googleNoindex: item.googleNoindex,
    jsonLd: [
      newsArticleLd({
        path: `/items/${item.id}`,
        headline: item.title,
        description: item.summary,
        image: item.indexable ? `/og/items/${item.id}.png` : "/og/site.png",
        datePublished: item.publishedAt ?? item.discoveredAt,
        inLanguage: contentHtmlLanguage(item, localeFromMatches(matches ?? [])),
        basedOn: item.links.original,
        keywords: item.tags,
      }),
      breadcrumbLd([
        { name: SITE.name, path: "/" },
        { name: item.selected ? "精选" : "全部动态", path: item.selected ? "/" : "/all" },
        { name: item.title, path: `/items/${item.id}` },
      ]),
    ],
  }, localeFromMatches(matches ?? []));
}

/** WeChat's in-app browser cannot save downloads: there the Markdown is copied instead. */
function inWeChat(): boolean {
  return typeof navigator !== "undefined" && /MicroMessenger/i.test(navigator.userAgent);
}

/** The byline, unless the source's name already says it (公众号：卡尔的AI沃茨 by AI沃茨, Claude：YouTube by Claude). */
function bylineOf(author: string | null, source: string): string | null {
  const key = (s: string) => s.toLowerCase().replace(/[\s\p{P}]/gu, "");
  const a = author ? key(author) : "";
  const s = key(source);
  return a && !s.includes(a) && !a.includes(s) ? author : null;
}

/** "2026-11-07" as "2026年11月7日". */
const dayLabel = (date: string) => date.replace(/^(\d+)-0?(\d+)-0?(\d+)$/, "$1年$2月$3日");

/** "11月7日 AI 日报 · 头条": the daily that carries the article, named as the site names its issues. */
function dailyName(daily: NonNullable<SiteItemDetail["daily"]>, tx: (message: string) => string): string {
  return `${tx(reportDateLabel("daily", daily.key))} ${tx(withSubject(REPORT_NAMES.daily))}${daily.lead ? ` · ${tx("头条")}` : ""}`;
}

/**
 * The tag chips that go beside the article's topic chips (every place showing tags shows all its topics): a
 * tag that is a topic's own leads to the topic's page, not to a filtered list search engines are kept from,
 * and beside that topic's chip it is not repeated.
 */
function tagChips(item: SiteItemDetail): Array<{ tag: string; to: string }> {
  const shown = new Set(item.topics.map((t) => t.slug));
  return item.tags.flatMap((tag) => {
    const topic = item.tagTopics[tag];
    if (topic && shown.has(topic)) return [];
    return [{ tag, to: topic ? `/topics/${topic}` : `/all?tag=${encodeURIComponent(tag)}` }];
  });
}

export default function ItemPage() {
  const tx = useTranslate();
  const locale = useLocale();
  const { item, nextReads, followups, earlier, headline } = useLoaderData<typeof loader>();
  const navigate = useNavigate();
  const hasTranslation = item.hasTranslation;
  const lang = item.bodyLanguage;
  const [posterRequested, setPosterRequested] = useState(false);
  const [posterOpen, setPosterOpen] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  /** The sky, with its own way back, has scrolled away. */
  const [reading, setReading] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [sharedCopied, setSharedCopied] = useState(false);
  useEffect(() => markRead(item.id), [item.id]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 1800);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    if (!sharedCopied) return;
    const t = setTimeout(() => setSharedCopied(false), 2000);
    return () => clearTimeout(t);
  }, [sharedCopied]);
  const closePoster = useCallback(() => setPosterOpen(false), []);
  const openPoster = () => {
    setPosterRequested(true);
    setPosterOpen(true);
  };
  const share = async () => {
    const r = await shareOrCopy(item.title, `${siteUrl()}${localePath(`/items/${item.id}`, locale)}`);
    if (r === "copied") {
      setSharedCopied(true);
      setToast(tx("链接已复制"));
    }
  };

  const copyMarkdown = async () => {
    try {
      const res = await fetch(`/items/${item.id}/markdown?lang=${locale}`);
      if (!res.ok) throw new Error(String(res.status));
      await copyText(await res.text());
      setToast(tx("Markdown 已复制"));
    } catch {
      setToast(tx("复制失败，请在浏览器中打开后导出"));
    }
  };

  const bodyHtml = lang === "zh" ? (item.body?.zh ?? item.body?.original) : (item.body?.original ?? item.body?.zh);
  const actualBodyLocale = !item.bodyContentLanguage && lang === "zh" && item.body?.zh ? "zh" : bodyLocale(item.bodyContentLanguage, locale, item.language);
  const bodyLabel = !item.body ? null : item.bodyContentLanguage?.status === "translated" && actualBodyLocale === locale
    ? locale === "en" ? "Body · English translation" : "正文 · 中文译文"
    : actualBodyLocale && actualBodyLocale !== locale
      ? locale === "en" ? "Body · English edition pending (original content)" : "正文 · 中文版本尚未就绪（原文）"
      : item.bodyContentLanguage && !actualBodyLocale
        ? locale === "en" ? "Body · Original content (language unverified)" : "正文 · 原文（语言尚未确认）"
        : lang === "zh" && item.body.zhKind === "translation" ? tx("正文 · AI 翻译") : tx("正文");
  const isX = item.channel === "x" && !!item.x;
  // A post reads under its author; one that publishes a long X Article reads like an article, under its headline.
  const isPost = isX && !item.x!.article;
  const summaryOnly = item.readingMode === "summary-only";
  const showOutline = item.outline.length >= 3;
  const fromX = item.channel === "x";
  const originalLabel = fromX ? tx("在 X 查看原推") : tx("打开原文");

  const related = item.relatedStories.filter((s) => s.publicId !== item.story?.publicId);
  const daily = item.daily && { to: `/daily/${item.daily.key}`, name: dailyName(item.daily, tx) };
  const tags = tagChips(item);

  const back = () => {
    markBack();
    if (window.history.state?.idx > 0) navigate(-1);
    else navigate(item.selected ? "/" : "/all");
  };
  const backButton = (
    <button type="button" onClick={back} className="item-back group">
      <IconArrowLeft size={16} className="transition-transform duration-200 ease-[var(--spring-snappy)] group-hover:-translate-x-0.5" /><Text value="返回" /></button>
  );
  const score = shownScore(item.score);
  const moreMenu = (
    <div className="hidden lg:block">
      <Menu label={tx("更多操作")} trigger={<IconMenu size={17} />}>
        {(close) => (
          <>
            {score !== null && (
              <div className="border-b border-line-soft px-3 pb-2 pt-1.5 text-[12px] text-ink-4">
                <Text value="AI 评分" /> <span className="num text-ink-2">{Math.round(score)}</span>
              </div>
            )}
            <MenuItem icon={<IconShare size={15} />} onSelect={() => { close(); void share(); }}><Text value="分享链接" /></MenuItem>
            <MenuItem icon={<IconImage size={15} />} onSelect={() => { close(); openPoster(); }}><Text value="生成分享海报" /></MenuItem>
            <MenuItem
              icon={<IconCopy size={15} />}
              onSelect={async () => {
                close();
                try {
                  await copyText(`${siteUrl()}${localePath(`/items/${item.id}`, locale)}`);
                  setToast(tx("链接已复制"));
                } catch {
                  // clipboard unavailable
                }
              }}
            ><Text value="复制链接" /></MenuItem>
            {item.markdownAvailable &&
              (inWeChat() ? (
                <MenuItem icon={<IconDownload size={15} />} onSelect={() => { close(); void copyMarkdown(); }}><Text value="复制 Markdown" /></MenuItem>
              ) : (
                <MenuItem icon={<IconDownload size={15} />} href={`/items/${item.id}/markdown?lang=${locale}`} download onSelect={close}><Text value="导出 Markdown" /></MenuItem>
              ))}
          </>
        )}
      </Menu>
    </div>
  );
  const mobileActionRows: ActionRow[] = [
    { key: "share", label: "分享链接", icon: <IconShare size={17} />, onSelect: () => { void share(); } },
    { key: "poster", label: "生成分享海报", icon: <IconImage size={17} />, onSelect: openPoster },
    {
      key: "copy",
      label: "复制链接",
      icon: <IconCopy size={17} />,
      onSelect: async () => {
        try {
          await copyText(`${siteUrl()}${localePath(`/items/${item.id}`, locale)}`);
          setToast(tx("链接已复制"));
        } catch {
          // clipboard unavailable
        }
      },
    },
    ...(item.markdownAvailable
      ? [inWeChat()
        ? { key: "md-copy", label: "复制 Markdown", icon: <IconDownload size={17} />, onSelect: () => { void copyMarkdown(); } }
        : { key: "md-download", label: "导出 Markdown", icon: <IconDownload size={17} />, href: `/items/${item.id}/markdown?lang=${locale}`, download: true }]
      : []),
  ];
  const category = item.category ? CATEGORIES.find((c) => c.key === item.category) : null;
  // An X post's source name already ends in "· X"; its author is the account's handle.
  const byline = isX ? `@${item.x!.handle}` : fromX && item.author ? `@${item.author.replace(/^@/, "")}` : bylineOf(item.author, item.source.name);
  // Post text keeps t.co short links that say nothing on their own: the page names how many the post has.
  const { text: summaryText, links: postLinks } = fromX && item.summary ? withoutShortLinks(item.summary) : { text: item.summary, links: 0 };
  // The names the summary mentions link to their pages, each once.
  const [opening, then] = firstSentence(summaryText ?? "");
  const [openingRuns, thenRuns] = useMemo(() => linkMentions([opening, then], item.mentions), [opening, then, item.mentions]);
  const [outlineRef, outlineOverscroll] = useContainedScroll<HTMLElement>();
  const outlineIds = useMemo(() => item.outline.map((o) => o.id), [item.outline]);
  const [activeSection, goSection] = useCurrentSection(outlineIds, showOutline);
  // Keep the active heading gently centred inside an overflowing outline rail without moving the page.
  useEffect(() => {
    if (!showOutline || !activeSection) return;
    const nav = outlineRef.current;
    if (!nav || nav.scrollHeight <= nav.clientHeight || nav.matches(":focus-within")) return;
    const activeLink = nav.querySelector<HTMLElement>('a[aria-current="location"]');
    if (!activeLink) return;
    const navRect = nav.getBoundingClientRect();
    const linkRect = activeLink.getBoundingClientRect();
    const pad = 36;
    if (linkRect.top < navRect.top + pad || linkRect.bottom > navRect.bottom - pad) {
      const targetTop = nav.scrollTop + (linkRect.top - navRect.top) - nav.clientHeight / 2 + linkRect.height / 2;
      nav.scrollTo({ top: Math.max(0, targetTop), behavior: scrollBehavior() });
    }
  }, [activeSection, showOutline, outlineRef]);
  const outline = showOutline && (
    <nav ref={outlineRef} aria-label={tx("本文目录")} tabIndex={outlineOverscroll ? 0 : undefined} onKeyDown={(e) => {
      const nav = e.currentTarget;
      if (nav.scrollHeight <= nav.clientHeight || e.altKey || e.ctrlKey || e.metaKey) return;
      const up = ["ArrowUp", "PageUp", "Home"].includes(e.key) || (e.key === " " && e.shiftKey);
      const down = ["ArrowDown", "PageDown", "End"].includes(e.key) || (e.key === " " && !e.shiftKey);
      if ((up && nav.scrollTop <= 0) || (down && nav.scrollTop + nav.clientHeight >= nav.scrollHeight - 1)) e.preventDefault();
    }} className={`scrollbar-thin max-h-[calc(100vh-6rem)] overflow-y-auto ${outlineOverscroll}`}>
      <h2 className="text-[12px] font-semibold tracking-[0.14em] uppercase text-ink-4"><Text value="本文目录" /></h2>
      <ol className="-ml-px mt-2.5 space-y-0.5 border-l border-line">
        {item.outline.map((o) => {
          const active = activeSection === o.id;
          return (
            <li key={o.id}>
              <a
                href={`#${o.id}`}
                aria-current={active ? "location" : undefined}
                onClick={(e) => {
                  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                  if (!document.getElementById(o.id)) return;
                  e.preventDefault();
                  goSection(o.id);
                }}
                className={`-ml-px block rounded-r-mark border-l-2 py-1.5 pr-2 text-[13px] leading-snug transition-[color,background-color,border-color] duration-200 ${o.level > 2 ? "pl-5" : "pl-3"} ${active ? "border-accent bg-accent-softer font-medium text-ink" : "border-transparent text-ink-3 hover:border-line-strong hover:bg-bg-sunk/50 hover:text-ink"}`}
              >
                {o.text}
              </a>
            </li>
          );
        })}
      </ol>
    </nav>
  );

  const storyLang = item.story ? contentHtmlLanguage(item.story, locale) ?? "und" : "und";
  const brief = item.story?.brief, digest = item.story?.digest ?? null;
  // A post's own words are the page; quoting a sentence of them again says nothing.
  const quote = summaryOnly || isPost ? null : item.fact?.quote ?? null;
  // The sky's hour is the one the lists show; the original names another day when it was found later.
  const published = item.publishedAt && beijingDate(item.publishedAt) !== beijingDate(item.timelineAt) ? beijingDate(item.publishedAt) : null;
  const showSummary = summaryText && (!isPost || summaryText.replace(/\s+/g, " ").trim() !== item.title);
  const otherTitle = !fromX && item.originalTitle && item.originalTitle !== item.title ? item.originalTitle : null;
  const originalLink = { href: item.links.original, target: "_blank", rel: "noopener noreferrer", ...outboundLink(item.links.original) };
  const postMedia = isX && <>
    {item.x!.media.length > 0 && <MediaGallery media={item.x!.media} postUrl={item.links.original} />}
    {item.x!.quoted?.html && <QuotedPost quoted={item.x!.quoted} original={lang === "original"} />}
  </>;

  return (
    <div className="item-page" data-page-light={pageLight(item.timelineAt)}>
      {item.body && <ReadingGear />}
      <StorySky at={item.timelineAt} onLeave={setReading}>
        <p className="item-when">{backButton}<SkyTime at={item.timelineAt} /></p>
        <h1 lang={contentHtmlLanguage(item, locale) ?? "und"} style={{ "--n": Math.max(9, measureOf(item.title)).toFixed(1) } as CSSProperties}><Headline runs={headline} /></h1>
        <p className="item-from">
          <span>
            {isX ? `${item.x!.authorName} · X` : item.source.name}
            <span className="item-from-extra"><AuthorRole role={item.authorRole} />{byline && ` · ${byline}`}</span>
          </span>
          <a {...originalLink}>{originalLabel} <IconArrowUpRight size={15} /></a>
        </p>
      </StorySky>

      {/* What to do with the story, and the way back, once its sky has scrolled away. */}
      <div className="item-bar">
        {reading && backButton}
        <span className="flex-1" />
        <StarPill item={item} />
        {showOutline && (
          <button
            type="button"
            onClick={() => setOutlineOpen(true)}
            aria-label={tx("本文目录")}
            aria-haspopup="dialog"
            aria-expanded={outlineOpen}
            className="item-bar-icon item-bar-mobile"
          >
            <IconList size={17} />
          </button>
        )}
        <button
          type="button"
          onClick={share}
          aria-label={tx("分享")}
          className={`item-bar-icon ${showOutline ? "item-bar-wide-only" : ""}`}
        >
          <span key={sharedCopied ? "ok" : "share"} className={`flex ${sharedCopied ? "anim-swap-in" : ""}`}>{sharedCopied ? <IconCheck size={16} /> : <IconShare size={16} />}</span>
        </button>
        <a {...originalLink}><Text value="原文" /><IconExternal size={13} /></a>
        {moreMenu}
        <button
          type="button"
          onClick={() => setActionsOpen(true)}
          aria-label={tx("更多操作")}
          aria-haspopup="dialog"
          aria-expanded={actionsOpen}
          className="item-bar-icon item-bar-mobile"
        >
          <IconMenu size={17} />
        </button>
      </div>

      <article lang={contentHtmlLanguage(item, locale)}>
        <div className="item-read">
          <div>
            <ContentLanguage content={item} />
            {showSummary && <p className="item-lede" data-long={measureOf(opening) > 130 || undefined}><MentionText runs={openingRuns!} /></p>}
            {showSummary && then && <p className="item-then"><MentionText runs={thenRuns!} /></p>}
            {postLinks > 0 && <a {...originalLink} className="item-more">{tx("原帖含 {0} 个链接", postLinks)} <IconArrowUpRight size={14} /></a>}
            {item.reason && !summaryOnly && (
              <div className="item-why-wrap">
                <div className="mobile-card">
                  <p className="item-why"><b><Text value="为什么重要" /></b>{item.reason}</p>
                </div>
              </div>
            )}
            {item.xCounts && <XCountsLine counts={item.xCounts} />}
            {item.sameEvent && (
              <p className="item-note">
                <Text value="同一新闻，精选展示" /><Link viewTransition to={`/items/${item.sameEvent.id}`}>《{item.sameEvent.title}》</Link>
              </p>
            )}
            {summaryOnly && <p className="item-note"><Text value="应来源方要求，这里只提供摘要与原文入口。完整内容请阅读原文。" /></p>}
            {!item.body && postMedia}
          </div>
          {(item.cover || otherTitle || published) && (
            <aside className="item-aside">
              {/* The original page's own share picture, credited and linked to it like a link preview. */}
              {item.cover && (
                <figure>
                  <a {...originalLink}>
                    <img src={item.cover.url} srcSet={item.cover.srcSet} sizes="(min-width: 960px) 40vw, calc(100vw - 40px)" width={item.cover.width ?? undefined} height={item.cover.height ?? undefined} alt="" decoding="async" />
                  </a>
                  <figcaption>{tx("图片来自 {0}", item.source.name)}</figcaption>
                </figure>
              )}
              {otherTitle && <p lang="und">{otherTitle}</p>}
              {published && <p>{tx("原文发布于 {0}", tx(dayLabel(published)))}</p>}
            </aside>
          )}
        </div>

        {item.body && bodyHtml && (
          <div className="item-read item-body">
            <section>
              <div className="mb-7 flex items-center justify-between gap-3">
                <span className="text-[14px] text-ink-3">{bodyLabel}</span>
                {hasTranslation && locale === "zh" && (
                  <PillTabs
                    size="xs"
                    layoutId="item-body-lang"
                    label={tx("正文语言")}
                    active={lang}
                    items={[
                      { key: "zh", label: tx("中文"), prefetch: "intent", replace: true, to: `/items/${item.id}` },
                      { key: "original", label: tx("原文"), prefetch: "intent", replace: true, to: `/items/${item.id}/original` },
                    ]}
                  />
                )}
              </div>
              {hasTranslation && lang === "zh" && !item.body.complete && <p className="item-note mb-6"><Text value="译文尚不完整，完整内容请切换到原文。" /></p>}
              {showOutline && (
                <button
                  type="button"
                  onClick={() => setOutlineOpen(true)}
                  aria-haspopup="dialog"
                  aria-expanded={outlineOpen}
                  className="tap-scale mb-6 inline-flex min-h-11 items-center gap-2 rounded-full border border-line-strong bg-surface px-4 text-[14px] font-medium text-ink-2 transition-colors active:bg-bg-sunk lg:hidden"
                >
                  <IconList size={16} className="text-ink-3" />
                  <span><Text value="本文目录" /></span>
                  <span className="num text-[12px] text-ink-4">{item.outline.length}</span>
                </button>
              )}
              <ArticleBody html={bodyHtml} lang={actualBodyLocale ?? "und"} />
              {postMedia}
            </section>
            {showOutline && <aside className="hidden lg:block"><div className="sticky top-20 max-w-[300px]">{outline}</div></aside>}
          </div>
        )}

        {brief && <ItemNumbers brief={brief} lang={storyLang} />}
        <StoryDigest digest={digest} lang={storyLang} quote={quote} source={item.source.name} />
        {brief && <ItemComparisons brief={brief} lang={storyLang} />}

        {/* Already-public official/first-party X charts covering this exact fact (when no inline web body is shown). */}
        {!item.body && !isX && item.factMedia && item.factMedia.items.length > 0 && (
          <section className="item-story">
            <h2><Text value="官方图表" /></h2>
            <Link viewTransition to={`/items/${item.factMedia.itemId}`} className="item-more">{tx("图表来自 {0}", item.factMedia.sourceName)} · <Text value="查看原帖" /></Link>
            <MediaGallery media={item.factMedia.items} postUrl={item.factMedia.postUrl} contain />
          </section>
        )}

        {item.group && item.group.reportCount > 1 && <ItemSources group={item.group} currentId={item.id} />}
        {item.story && <StoryFollowups followups={followups} story={item.story} current={{ id: item.id, title: item.title, timelineAt: item.timelineAt }} />}

        <div className="item-onward">
          <SubscribeCta source="item_inline" sticky sample={{ to: "/daily" }} />
          <div>
            {/* The article's way on is the issue that carries it; signing up happens there. */}
            {daily && <Link viewTransition to={daily.to} data-item-daily className="item-issue"><span>{tx("这条收录于 {0}", daily.name)}</span> <IconArrowUpRight size={16} /></Link>}
            <NextReads plain reads={nextReads} related={[
              ...(item.story ? [{ to: `/story/${item.story.publicId}`, title: item.story.title, label: "查看这件事的完整进展" }] : []),
              ...related.map((s) => ({ to: `/story/${s.publicId}`, title: s.title, label: "相关事件" })),
            ]} />
          </div>
        </div>
        <EditionGuide reads={nextReads} variant="item" />
        {(category || item.topics.length > 0 || tags.length > 0) && (
          <p className="item-topics">
            {category && <Link viewTransition to={`/all?category=${category.key}`}>{tx(category.label)}</Link>}
            {item.topics.map((t) => <Link viewTransition key={t.slug} to={`/topics/${t.slug}`}>{t.name}</Link>)}
            {tags.slice(0, 8).map(({ tag, to }) => <Link key={tag} to={to}>#{tx(tag)}</Link>)}
          </p>
        )}
      </article>

      {earlier && <EarlierSky {...earlier} />}

      {showOutline && <OutlineSheet open={outlineOpen} onClose={() => setOutlineOpen(false)} outline={item.outline} />}
      <ActionsSheet open={actionsOpen} onClose={() => setActionsOpen(false)} rows={mobileActionRows} />
      {posterRequested && (
        <Suspense fallback={null}>
          <PosterSheet path={`/og/posters/${item.id}.png`} name={item.id} title={item.title} open={posterOpen} onClose={closePoster} />
        </Suspense>
      )}
      {toast && (
        <div role="status" className="mobile-toast anim-notice-in fixed bottom-[calc(var(--bottom-offset,54px+env(safe-area-inset-bottom,0px))+16px)] left-1/2 z-50 flex max-w-[calc(100vw-24px)] -translate-x-1/2 items-center gap-1.5 rounded-full bg-ink px-4 py-2 text-[13px] font-medium text-bg shadow-[var(--shadow-pop)] lg:bottom-8">
          <IconCheck size={14} className="shrink-0 text-ok" />
          {toast}
        </div>
      )}
    </div>
  );
}
