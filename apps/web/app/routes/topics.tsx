import { useLoaderData } from "react-router";
import { localeFromMatches, Text, translate, useTranslate } from "../lib/i18n";
import { SITE, subjectAfter, withSubject } from "@aihot/site";
import type { Route } from "./+types/topics";
import type { TopicSummary, TopicsResponse } from "@aihot/contracts/site";
import { apiGet, cachedPage } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { breadcrumbLd, pageMeta, siteUrl } from "../lib/seo";
import { relativeTime } from "../lib/format";
import { IconChevronRight } from "../components/icons";
import { IntentLink } from "../components/ui/IntentLink";
import { BrandMark } from "../components/BrandMark";
import { Deck } from "../components/shell/Deck";

export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: { request: Request }) {
  return cachedPage(300, await apiGet<TopicsResponse>("/api/site/topics", { request, signal: request.signal }));
}

export function meta({ loaderData, matches }: Route.MetaArgs) {
  const locale = localeFromMatches(matches ?? []);
  if (!loaderData) return pageMeta({ title: SITE.topicsTitle, path: "/topics", image: "/og/pages/topics.png" }, locale);
  const { groups, topics } = loaderData;
  // Names arrive in the edition's language; only the separator differs.
  const sep = locale === "en" ? ", " : "、";
  const by = groups.map((g) => (locale === "en" ? g.name.toLowerCase() : g.name)).join(sep);
  const indexed = topics.filter((t) => t.indexable);
  const named = indexed.slice(0, 6).map((t) => t.name.split(" / ")[0]).join(sep);
  const base = siteUrl();
  return pageMeta({
    title: SITE.topicsTitle,
    description: locale === "en"
      ? `Latest ${SITE.subject} news by ${by}: ${named ? `${named} and more, ` : ""}${topics.length} topics with the newest picks and key developments, updated continuously.`
      : `按${by}${subjectAfter("追踪", "最新动态")}：${named ? `${named}等 ` : ""}${topics.length} 个主题，浏览最新精选与重要进展，持续更新。`,
    path: "/topics",
    image: "/og/pages/topics.png",
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        "@id": `${base}/topics#collection`,
        url: `${base}/topics`,
        name: translate(locale, withSubject("主题")),
        inLanguage: SITE.locale,
        isPartOf: { "@id": `${base}/#website` },
        mainEntity: {
          "@type": "ItemList",
          numberOfItems: indexed.length,
          itemListElement: indexed.map((t, i) => ({ "@type": "ListItem", position: i + 1, name: t.name, url: `${base}/topics/${t.slug}` })),
        },
      },
      breadcrumbLd([{ name: SITE.name, path: "/" }, { name: translate(locale, "主题"), path: "/topics" }]),
    ],
  }, locale);
}

/** Phones: a row per topic in a grouped list; wider screens: a card per topic. */
function TopicCard({ t }: { t: TopicSummary }) {
  const tx = useTranslate();
  return (
    <IntentLink
      viewTransition
      to={`/topics/${t.slug}`}
      className="group flex items-center gap-3 py-3 pl-4 pr-3 transition-colors active:bg-bg-sunk lg:card lg:card-hover lg:h-full lg:flex-col lg:items-stretch lg:gap-0 lg:px-5 lg:py-4 lg:active:bg-surface"
    >
      {t.brand && (
        <span className="flex shrink-0 lg:hidden">
          <BrandMark brand={t.brand} size={30} />
        </span>
      )}
      <span className="min-w-0 flex-1 lg:flex lg:flex-col">
        <span className="flex items-center gap-2.5 text-[15.5px] font-semibold text-ink transition-colors group-hover:text-accent lg:text-[15px] lg:font-bold">
          {t.brand && (
            <span className="hidden lg:flex">
              <BrandMark brand={t.brand} size={22} />
            </span>
          )}
          <span className="min-w-0 flex-1 truncate">{t.name}</span>
          <IconChevronRight size={14} className="hidden shrink-0 -translate-x-1 text-accent opacity-0 transition-[opacity,transform] duration-200 ease-[var(--spring-snappy)] group-hover:translate-x-0 group-hover:opacity-100 lg:block" />
        </span>
        <span className="mt-0.5 line-clamp-1 text-[12.5px] leading-[1.6] text-ink-4 lg:mt-1.5 lg:line-clamp-2 lg:flex-1 lg:text-[13px] lg:leading-[1.65] lg:text-ink-2">
          {t.latest?.title ?? t.definition}
        </span>
        <span className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11.5px] text-ink-4 lg:mt-3.5 lg:justify-between lg:border-t lg:border-line-soft/75 lg:pt-2.5">
          {t.latest && <time dateTime={t.latest.at} suppressHydrationWarning>{tx(relativeTime(t.latest.at))}</time>}
          <span>
            {t.recent > 0 ? (
              <>
                <Text value="近 30 天" /> <span className="num font-semibold text-ink-3">{t.recent}</span><Text value="条" />
              </>
            ) : (
              <Text value="近 30 天暂无新精选" />
            )}
          </span>
        </span>
      </span>
      <IconChevronRight size={16} className="shrink-0 text-ink-4 lg:hidden" />
    </IntentLink>
  );
}

export default function TopicsPage() {
  const tx = useTranslate();
  const { groups, topics } = useLoaderData<typeof loader>();
  return (
    <div className="pb-10">
      <Deck
        art="topics"
        label={tx("主题索引")}
        kicker={<><Text value="主题索引 ·" /><span className="num">{topics.length}</span><Text value="个主题" /></>}
        title={tx("按主题看 AI")}
        description={tx("按公司与模型、技术方向、内容形态浏览，持续汇集近期焦点与精选。")}
      />
      {groups.map((g) => {
        const list = topics.filter((t) => t.group === g.key);
        return (
          <section key={g.key} aria-labelledby={`topics-${g.key}`} className="pt-8">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-b border-line-soft/75 pb-2.5">
              <h2 id={`topics-${g.key}`} className="text-[15px] font-bold tracking-[-0.01em] text-ink">
                {g.name}
              </h2>
              <p className="text-[12px] text-ink-4">{g.blurb}</p>
              <span className="mono ml-auto text-[11.5px] text-ink-4">{list.length}</span>
            </div>
            <ul className="mt-3 divide-y divide-line-soft overflow-hidden rounded-card border border-line bg-surface lg:mt-4 lg:grid lg:grid-cols-3 lg:gap-3 lg:divide-y-0 lg:overflow-visible lg:rounded-none lg:border-0 lg:bg-transparent xl:grid-cols-4">
              {list.map((t) => (
                <li key={t.slug}>
                  <TopicCard t={t} />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
