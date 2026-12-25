import { useLoaderData } from "react-router";
import { localeFromMatches, Text, translate, useTranslate } from "../lib/i18n";
import { SITE, subjectAfter, withSubject } from "@aihot/site";
import type { Route } from "./+types/topics";
import type { TopicSummary, TopicsResponse } from "@aihot/contracts/site";
import { apiGet, cachedPage } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { breadcrumbLd, pageMeta, siteUrl } from "../lib/seo";
import { relativeTime } from "../lib/format";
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

/** One topic: its mark and name, the latest pick's title (desktop), and how much it published lately. */
function TopicRow({ t }: { t: TopicSummary }) {
  const tx = useTranslate();
  return (
    <IntentLink viewTransition to={`/topics/${t.slug}`} className="group tap-row -mx-1 block min-h-11 rounded-tile px-1 py-3.5 transition-colors active:bg-bg-sunk lg:-mx-3 lg:min-h-0 lg:px-3 lg:hover:bg-bg-sunk">
      <span className="flex items-center gap-2.5">
        {t.brand && <BrandMark brand={t.brand} size={22} />}
        <span className="min-w-0 flex-1 truncate text-[16px] font-semibold text-ink transition-colors group-hover:text-accent">{t.name}</span>
        {t.latest && <time dateTime={t.latest.at} className="shrink-0 text-[12px] text-ink-4" suppressHydrationWarning>{tx(relativeTime(t.latest.at))}</time>}
      </span>
      <span className="mt-1.5 hidden text-[14px] leading-[1.6] text-ink-3 lg:line-clamp-2 lg:block">{t.latest?.title ?? t.definition}</span>
      <span className="mt-1 block text-[12px] text-ink-4 lg:mt-1.5">
        {t.recent > 0 ? (
          <>
            <Text value="近 30 天" /> <span className="num font-semibold text-ink-3">{t.recent}</span><Text value="条" />
          </>
        ) : (
          <Text value="近 30 天暂无新精选" />
        )}
      </span>
    </IntentLink>
  );
}

export default function TopicsPage() {
  const tx = useTranslate();
  const { groups, topics } = useLoaderData<typeof loader>();
  return (
    <div className="pb-10">
      <Deck
        label={tx("主题索引")}
        kicker={<><Text value="主题索引 ·" /><span className="num">{topics.length}</span><Text value="个主题" /></>}
        title={tx("按主题看 AI")}
        description={<span className="hidden lg:block">{tx("按公司与模型、技术方向、内容形态浏览，持续汇集近期焦点与精选。")}</span>}
      />
      {groups.map((g) => {
        const list = topics.filter((t) => t.group === g.key);
        return (
          <section key={g.key} aria-labelledby={`topics-${g.key}`} className="pt-7 lg:pt-10">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 pb-2.5 lg:border-b lg:border-line">
              <h2 id={`topics-${g.key}`} className="text-[18px] font-bold tracking-[-0.01em] text-ink">
                {g.name}
              </h2>
              <p className="hidden text-[12px] text-ink-4 lg:block">{g.blurb}</p>
              <span className="mono ml-auto text-[12px] text-ink-4">{list.length}</span>
            </div>
            <div className="mobile-card-tight lg:mt-0">
              <ul className="grid grid-cols-[minmax(0,1fr)] lg:grid-cols-3 lg:gap-x-12">
                {list.map((t) => (
                  <li key={t.slug} className="border-b border-line-soft last:border-b-0 lg:last:border-b">
                    <TopicRow t={t} />
                  </li>
                ))}
              </ul>
            </div>
          </section>
        );
      })}
    </div>
  );
}
