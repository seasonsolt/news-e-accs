import { Link } from "@aihot/web/lib/navigation";
import { localeFromMatches, Text, translate, useTranslate } from "@aihot/web/lib/i18n";
import { SITE } from "@aihot/site";
import { useLoaderData } from "react-router";
import type { LbSourcesResponse } from "@aihot/leaderboard/contracts";
import { loadOr404 } from "@aihot/web/lib/api.server";
import { breadcrumbLd, pageMeta } from "@aihot/web/lib/seo";
import { BrandMark } from "@aihot/web/components/BrandMark";
import { Lineage } from "../features/Lineage";
import { SaturatedChip, StatusChip } from "../features/StatusChip";
import { pct } from "../features/format";
import { IconArrowLeft, IconArrowUpRight } from "@aihot/web/components/icons";
import { Deck } from "@aihot/web/components/shell/Deck";

export async function loader({ request }: { request: Request }) {
  return loadOr404<LbSourcesResponse>("/api/site/leaderboard/sources", { request, signal: request.signal });
}

export function meta({ matches }: { matches?: Array<{ id: string; data?: unknown }> } = {}) {
  const locale = localeFromMatches(matches ?? []);
  const tx = (message: string, ...values: unknown[]) => translate(locale, message, ...values);
  return pageMeta({
    title: tx("评测来源"),
    description: tx("了解 {0} 采用和观察中的评测来源、方法与数据进展。", SITE.name),
    path: "/leaderboard/sources",
    jsonLd: breadcrumbLd([
      { name: tx("模型榜"), path: "/leaderboard" },
      { name: tx("评测来源"), path: "/leaderboard/sources" },
    ]),
  }, locale);
}

export function headers() {
  return { "Cache-Control": "public, max-age=0, s-maxage=300, stale-while-revalidate=900" };
}

export default function LeaderboardSourcesPage() {
  const tx = useTranslate();
  const { groups, rankedCount, totalCount } = useLoaderData<typeof loader>();
  return (
    <div className="pb-12">
      <Deck light="gold"
        compact
        label={tx("评测来源")}
        kicker={<Link to="/leaderboard" className="inline-flex min-h-11 -my-2.5 items-center gap-1 hover:text-[var(--heat-hi)] lg:my-0 lg:min-h-0"><IconArrowLeft size={14} /><Text value="返回模型榜" /></Link>}
        title={tx("评测来源")}
        description={tx("每个来源测什么、怎样更新、是否进入排名，都可以在这里找到。")}
      />
      <header className="pb-2 pt-3">
        <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
          <div className="flex items-baseline gap-6">
            <span className="flex items-baseline gap-1.5">
              <span className="mono text-[24px] font-semibold text-ink">{rankedCount}</span>
              <span className="text-[12px] text-ink-4"><Text value="本轮参与排名" /></span>
            </span>
            <span className="flex items-baseline gap-1.5">
              <span className="mono text-[24px] font-semibold text-ink">{totalCount}</span>
              <span className="text-[12px] text-ink-4"><Text value="已审查来源与专项" /></span>
            </span>
          </div>
          <Link to="/leaderboard/rules" className="inline-flex min-h-11 items-center gap-1.5 text-[13px] text-ink-3 transition-colors hover:text-accent lg:min-h-0"><Text value="排名怎么算" /><IconArrowUpRight size={14} />
          </Link>
        </div>
      </header>

      <nav aria-label={tx("来源分组")} className="h-scroll-bleed scroll-fade-x scrollbar-none mt-3 flex gap-2 overflow-x-auto overscroll-x-contain pb-1 lg:mx-0 lg:flex-wrap lg:px-0">
        {groups.map((g) => (
          <a
            key={g.key}
            href={`#${g.key}`}
            className="tap-scale inline-flex h-11 shrink-0 items-center rounded-full border border-line bg-surface px-4 text-[13px] text-ink-3 transition-colors hover:border-line-strong hover:text-accent lg:h-8 lg:px-3"
          >
            {g.name}
          </a>
        ))}
      </nav>

      {groups.map((g) => (
        <section key={g.key} id={g.key} className="scroll-mt-6 pt-10">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-b border-line pb-2.5">
            <h2 className="text-[18px] font-bold tracking-[-0.01em] text-ink">{g.name}</h2>
            <p className="text-[13px] text-ink-4">{g.blurb}</p>
            <span className="mono ml-auto text-[12px] text-ink-4">{g.sources.length}</span>
          </div>
          {g.lineage.length > 0 && (
            <Lineage group={g} />
          )}
          <ul className="grid grid-cols-[minmax(0,1fr)] sm:grid-cols-2 sm:gap-x-8 lg:grid-cols-3 lg:gap-x-10">
            {g.sources.map((s) => (
              <li key={s.key} className="border-b border-line-soft">
                <Link to={`/leaderboard/sources/${s.key}`} className="group tap-row flex h-full flex-col rounded-tile py-4 transition-colors active:bg-bg-sunk lg:-mx-3 lg:px-3 lg:hover:bg-bg-sunk">
                  <span className="flex items-center justify-between gap-3">
                    <span className="flex min-w-0 items-center gap-2.5">
                      <BrandMark brand={s.brand} size={24} />
                      <span className="truncate text-[16px] font-bold leading-snug text-ink transition-colors group-hover:text-accent">{s.name}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      {s.saturated && <SaturatedChip spreadPp={s.spreadPp} />}
                      <StatusChip status={s.status} />
                    </span>
                  </span>
                  <span className="mt-2 line-clamp-3 flex-1 text-[13px] leading-[1.65] text-ink-3">{s.description}</span>
                  <span className="mt-3 flex items-center justify-between gap-3 text-[12px] text-ink-4">
                    <span className="min-w-0 truncate">{s.operator}</span>
                    <span className="flex shrink-0 items-center gap-2.5">
                      {s.budget !== null && <span className="num"><Text value="证据预算" />{pct(s.budget)}</span>}
                      <IconArrowUpRight size={13} className="transition-transform group-hover:-translate-y-px group-hover:translate-x-px" />
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}

      <p className="mt-10 border-t border-line pt-5 text-[12px] leading-relaxed text-ink-4"><Text value="“观察中”表示仍在核对数据、运行条件或使用边界，不参与综合榜和分类榜。“接近饱和”表示该评测前 10 名相差不到 3 个百分点、已难区分强模型，本轮按一半权重计分。同一评测的重复抓取和展示切片不会增加票权；不同评测之间的题库重叠仍需持续核对。" /></p>
    </div>
  );
}
