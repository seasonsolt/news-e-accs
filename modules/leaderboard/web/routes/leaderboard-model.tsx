import { Link } from "@aihot/web/lib/navigation";
import { localeFromMatches, Text, translate, useTranslate } from "@aihot/web/lib/i18n";
import { SITE } from "@aihot/site";
import { useEffect, useState, type ReactNode } from "react";
import { useLoaderData, useSearchParams } from "react-router";
import { Collapse } from "@aihot/web/components/ui/Presence";
import type { LoaderFunctionArgs, MetaArgs } from "react-router";
import type { LbComparison, LbEvidenceItem, LbModelDetail } from "@aihot/leaderboard/contracts";
import { LEADERBOARD_BOARD_LABELS, LEADERBOARD_PUBLIC_BOARDS } from "@aihot/leaderboard/taxonomy";
import { loadOr404, queryString } from "@aihot/web/lib/api.server";
import { requestAt, withAt } from "@aihot/web/features/chrono/at";
import { breadcrumbLd, pageMeta, siteUrl } from "@aihot/web/lib/seo";
import { BrandMark } from "@aihot/web/components/BrandMark";
import { Deck } from "@aihot/web/components/shell/Deck";
import { SubscribeCta } from "@aihot/web/features/subscribe/SubscribeCta";
import { EvidenceBadge } from "../features/Evidence";
import { boardHref, listPrice, pctFixed, shortStamp, tokensWan, yuan } from "../features/format";
import { IconArrowLeft, IconArrowRight, IconArrowUpRight, IconChevronDown, IconExternal } from "@aihot/web/components/icons";
import { beijingDate } from "@aihot/contracts/time";

export async function loader({ params, request }: LoaderFunctionArgs) {
  const at = requestAt(request);
  const detail = await loadOr404<LbModelDetail>(`/api/site/leaderboard/models/${encodeURIComponent(params.slug!)}${queryString({ at })}`, { request, signal: request.signal });
  return { ...detail, at };
}

export function meta({ matches, loaderData }: MetaArgs<typeof loader>) {
  const locale = localeFromMatches(matches ?? []);
  const tx = (message: string, ...values: unknown[]) => translate(locale, message, ...values);
  if (!loaderData) return pageMeta({ title: "页面不存在", path: "/leaderboard", noindex: true }, locale);
  const { model, price } = loaderData;
  const path = `/leaderboard/${model.slug}`;
  // English searches ask for a model's price, Chinese ones for its rank (Search Console, 2026-11): the English
  // title leads with pricing, and both descriptions open with the list price when there is one.
  const pricing = price?.input != null && price.output != null
    ? tx("每百万 token：输入 {0}、输出 {1}。", listPrice(price.input, price.currency), listPrice(price.output, price.currency))
    : "";
  const about = tx("查看 {0} 的 {1} 共识分、当前排名，以及它在各家公开评测榜单中的名次和原始分数。", model.name, SITE.name);
  return pageMeta({
    noindex: !!loaderData.at,
    title: tx("{0} 排名与各榜成绩", model.name),
    description: [pricing, about].filter(Boolean).join(locale === "zh" ? "" : " "),
    path,
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "Dataset",
        name: tx("{0} 在 {1} 模型榜的成绩", model.name, SITE.name),
        description: tx("{0} 的共识指数、分类名次与各项公开评测的原始成绩。", model.name),
        url: `${siteUrl()}${path}`,
        creator: { "@type": "Organization", name: SITE.name, url: siteUrl() },
        isAccessibleForFree: true,
      },
      breadcrumbLd([
        { name: tx("模型榜"), path: "/leaderboard" },
        { name: model.name, path },
      ]),
    ],
  }, locale);
}

export function headers() {
  return { "Cache-Control": "public, max-age=0, s-maxage=600, stale-while-revalidate=600" };
}

function Eyebrow({ children }: { children: ReactNode }) {
  return <span className="mono text-[12px] font-semibold tracking-[0.14em] text-accent">{children}</span>;
}

function SectionHead({ title, sub }: { title: string; sub: string }) {
  return (
    <>
      <h2 className="mt-2 text-[20px] font-bold leading-[1.5] text-ink">{title}</h2>
      <p className="mt-1 text-[13px] text-ink-3">{sub}</p>
    </>
  );
}

function Stat({ label, children, foot }: { label: string; children: ReactNode; foot?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col">
      <span className="text-[12px] text-ink-4">{label}</span>
      <span className="mono mt-2 text-[20px] font-semibold leading-tight text-ink">{children}</span>
      {foot && <span className="mt-1.5 text-[12px] text-ink-3">{foot}</span>}
    </div>
  );
}

function Capability({ d, from }: { d: LbModelDetail; from: string }) {
  const tx = useTranslate();
  return (
    <section className="mt-12">
      <SectionHead title={tx("各有所长，看得更清楚。")} sub={tx("每项能力单独计算。没有足够的实测，就留空。")} />
      <div className="mt-5 grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
        {d.categories.map((c) => (
          <Link
            key={c.key}
            to={boardHref(c.key)}
            className={`card card-hover tap-scale group flex h-full flex-col rounded-card p-3.5 sm:p-4 lg:p-[22px] ${c.key === from ? "border-accent/45" : ""}`}
          >
            <span className="flex items-center justify-between gap-2">
              <span className="text-[14px] font-semibold text-ink transition-colors group-hover:text-accent">{c.name}</span>
              {c.rank !== null ? (
                <span className={`mono text-[12px] font-semibold ${c.onBoard ? "text-accent" : "text-ink-4"}`}>{c.onBoard ? `#${c.rank}` : tx("30 名之外")}</span>
              ) : (
                <span className="text-[12px] text-ink-4"><Text value="证据待补齐" /></span>
              )}
            </span>
            {c.score !== null ? (
              <>
                <span className="mono mt-4 text-[36px] font-medium leading-none tracking-[-0.03em] text-ink">{c.score.toFixed(1)}</span>
                <span className="mt-auto pt-4 text-[12px] text-ink-3">{c.sourceCount}<Text value="项评测支持" /></span>
              </>
            ) : (
              <>
                <span className="mono mt-4 text-[36px] font-medium leading-none text-ink-4">—</span>
                <span className="mt-auto pt-4 text-[12px] text-ink-4"><Text value="暂无足够的可比成绩" /></span>
              </>
            )}
          </Link>
        ))}
      </div>
      <p className="mt-3 text-[12px] text-ink-4"><Text value="不同分类的分数反映各自参照组中的排序支持，不能直接相加或用来比较不同能力的绝对高低。" /></p>
    </section>
  );
}

function Stability({ d }: { d: LbModelDetail }) {
  const tx = useTranslate();
  const s = d.overall.stability;
  const rank = d.overall.rank;
  if (!s || rank === null) return null;
  return (
    <section className="mt-12">
      <SectionHead title={tx("综合名次，有多稳定？")} sub={tx("依次移除一项评测或一家机构、调整单项权重与误差处理，观察排名怎样变化。")} />
      <div className="mt-5 grid gap-5 border-b border-line pb-6 lg:grid-cols-[minmax(0,300px)_minmax(0,1fr)] lg:gap-10">
        <div>
          <span className="text-[12px] text-ink-4"><Text value="重新检查资格后的名次" /></span>
          <span className="mt-1 block text-[28px] font-bold leading-tight text-ink">{s.from === s.to ? tx("第 {0} 名", s.from) : tx("{0}—{1} 名", s.from, s.to)}</span>
          {d.overall.confidence && (
            <span className="mt-1 block">
              <EvidenceBadge confidence={d.overall.confidence} stability={null} rank={rank} />
            </span>
          )}
        </div>
        <div className="min-w-0">
          <p className="text-[13px] leading-relaxed text-ink-3">
            {s.unavailable > 0 ? tx("{0} 个情景下参评证据不足。", s.unavailable) : s.incomplete > 0 ? tx("{0} 个对照未完成。", s.incomplete) : tx("已完成的对照中均具备参评资格。")}<Text value="保持原候选不变时为" />{s.fixedFrom}—{s.fixedTo}<Text value="名。这个范围不是置信区间，也不包含从未公开的成绩。" /></p>
        </div>
      </div>
      {d.comparisons.length > 0 && <Comparisons d={d} />}
    </section>
  );
}

/** Net support in shared evaluations, as a signed number: positive favours this model. */
function NetValue({ net }: { net: number }) {
  const v = Math.round(net * 100) / 100;
  if (v === 0) return <span className="text-[12px] text-ink-4"><Text value="持平" /></span>;
  return <span className={`mono text-[13px] font-semibold ${v > 0 ? "text-accent" : "text-amber-ink"}`}>{v > 0 ? `+${v.toFixed(2)}` : `−${Math.abs(v).toFixed(2)}`}</span>;
}

function Comparisons({ d }: { d: LbModelDetail }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-b border-line">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="tap-row flex min-h-11 w-full items-center justify-between py-4 text-left">
        <span className="text-[14px] font-semibold text-ink"><Text value="查看与附近模型的共同证据" /></span>
        <span className={`text-[18px] leading-none text-ink-4 transition-transform duration-300 ${open ? "rotate-45" : ""}`}>
          +
        </span>
      </button>
      <Collapse open={open} duration={300}>
        <p className="text-[13px] text-ink-3"><Text value="净支持只看双方共同参加的评测。全局排序还需处理其他模型间的冲突，因此非相邻名次可能与单独比较不同。" /></p>
        <ul className="-mx-3 divide-y divide-line-soft pb-3 pt-2">
          {d.comparisons.map((c) => <ComparisonRow key={c.model.slug} c={c} name={d.model.name} />)}
        </ul>
      </Collapse>
    </div>
  );
}

function ComparisonRow({ c, name }: { c: LbComparison; name: string }) {
  const tx = useTranslate();
  const [open, setOpen] = useState(false);
  const favours = c.net > 1e-9 ? tx("共同证据支持本模型") : c.net < -1e-9 ? tx("共同证据支持对方") : tx("共同证据持平");
  return (
    <li>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="tap-row flex min-h-11 w-full items-center gap-3 rounded-tile px-3 py-3 text-left transition-colors hover:bg-bg-sunk">
        <BrandMark brand={c.model.brand} size={26} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-medium text-ink">{c.model.name} <span className="num text-[12px] text-ink-4">#{c.rank}</span></span>
          <span className="text-[12px] text-ink-3">{c.sharedCount}<Text value="项共同评测 ·" />{favours}</span>
        </span>
        <NetValue net={c.net} />
        <span className={`text-ink-4 transition-transform duration-300 ${open ? "rotate-180" : ""}`}><IconChevronDown size={15} /></span>
      </button>
      <Collapse open={open} duration={300}>
        <div className="px-3 pb-4">
          <p className="text-[13px] leading-relaxed text-ink-3"><Text value="双方共同拥有当前榜单" />{pctFixed(c.sharedWeight)}<Text value="的名义票权。下表展示各项评测采用的成绩，已知误差的软化处理会影响净支持，不只数赢了几项。" /></p>
          <div className="mt-3 overflow-x-auto overscroll-x-contain">
            <table className="w-full table-fixed text-[13px] sm:table-auto">
              <thead className="text-ink-4">
                <tr className="border-b border-line">
                  <th className="w-[40%] py-2 text-left font-medium sm:w-auto"><Text value="共同评测" /></th>
                  <th className="w-[22%] py-2 text-right font-medium sm:w-auto"><span className="block truncate">{name}</span></th>
                  <th className="w-[22%] py-2 text-right font-medium sm:w-auto"><span className="block truncate">{c.model.name}</span></th>
                  <th className="w-[16%] py-2 text-right font-medium sm:w-auto"><Text value="票权" /></th>
                </tr>
              </thead>
              <tbody>
                {c.rows.map((r) => (
                  <tr key={r.sourceKey} className="border-b border-line last:border-0">
                    <td className="py-2 pr-2"><Link to={`/leaderboard/sources/${r.sourceKey}`} className="inline-flex min-h-11 items-center text-ink-2 hover:text-accent lg:inline lg:min-h-0">{r.sourceName}</Link></td>
                    <td className="num py-2 text-right text-ink">{r.mine}</td>
                    <td className="num py-2 text-right text-ink-2">{r.theirs}</td>
                    <td className="num py-2 text-right text-ink-4">{pctFixed(r.weight)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {c.hasPage && (
            <Link to={`/leaderboard/${c.model.slug}`} className="mt-2 inline-flex min-h-11 items-center gap-1 text-[13px] font-medium text-accent lg:mt-3 lg:min-h-0"><Text value="查看" />{c.model.name}<Text value="的完整证据" /><IconArrowRight size={13} />
            </Link>
          )}
        </div>
      </Collapse>
    </li>
  );
}

function EvidenceRow({ it }: { it: LbEvidenceItem }) {
  const tx = useTranslate();
  const [open, setOpen] = useState(false);
  return (
    <li>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-center gap-3.5 rounded-tile py-3.5 text-left transition-colors hover:bg-bg-sunk lg:-mx-3 lg:w-[calc(100%+24px)] lg:px-3">
        <BrandMark brand={it.brand} size={28} className="max-sm:hidden" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-semibold text-ink">{it.sourceName}</span>
          <small className="text-[12px] text-ink-4">{it.usage}</small>
        </span>
        <span className="text-right">
          <span className="mono block text-[20px] font-medium leading-tight text-ink">{it.display}</span>
          {it.displayNote && <span className="block text-[12px] text-ink-4">{it.displayNote}</span>}
        </span>
        <span className={`grid size-6 shrink-0 place-items-center text-[18px] leading-none text-ink-4 transition-transform duration-300 ${open ? "rotate-45" : ""}`}>
          +
        </span>
      </button>
      <Collapse open={open} duration={300}>
        <dl className="grid gap-3 pb-5 pt-1 text-[13px] sm:grid-cols-2">
          <div>
            <dt className="text-ink-4"><Text value="原榜型号" /></dt>
            <dd className="mt-0.5 break-all font-mono text-[12px] text-ink-2">{it.sourceModelName ?? "—"}{it.sourceRank !== null && <span className="ml-1.5 font-sans text-ink-4"><Text value="原榜第" />{it.sourceRank}<Text value="名" /></span>}</dd>
          </div>
          <div>
            <dt className="text-ink-4"><Text value="代表配置" /></dt>
            <dd className="mt-0.5 text-ink-2">{it.configurationLabel ?? "—"}</dd>
          </div>
          {it.selectionReason && <p className="text-ink-3 sm:col-span-2">{it.selectionReason}</p>}
          <div className="sm:col-span-2">
            <dt className="text-ink-4"><Text value="本轮采用记录" /></dt>
            <dd className="num mt-0.5 text-ink-2"><Text value="来源数据" />{tx(shortStamp(it.upstreamAt))}<Text value="· 核验" />{tx(shortStamp(it.verifiedAt))} · {it.measuredAt ? tx("实测 {0}", tx(shortStamp(it.measuredAt))) : tx("实测日期未公开")}
              {it.carriedForward && tx(" · 沿用最近一次已核验记录")}
            </dd>
          </div>
          {it.components.length > 0 && (
            <div className="sm:col-span-2">
              {it.componentsNote && <p className="text-ink-3">{it.componentsNote}</p>}
              <div className="mt-2 flex flex-wrap gap-2">
                {it.components.map((c) => (
                  <span key={c.label} className="rounded-control bg-bg-sunk px-3 py-1.5">
                    <span className="block text-[12px] text-ink-4">{c.label}</span>
                    <span className="num text-[14px] font-semibold text-ink">{c.display}</span>
                  </span>
                ))}
              </div>
            </div>
          )}
          <div className="flex flex-wrap gap-4 sm:col-span-2">
            <Link to={`/leaderboard/sources/${it.sourceKey}`} className="inline-flex min-h-11 items-center gap-1 font-medium text-accent lg:min-h-0"><Text value="查看这项评测" /><IconArrowRight size={13} /></Link>
            {it.officialUrl && (
              <a href={it.officialUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-1 text-ink-3 hover:text-accent lg:min-h-0"><Text value="官方来源" /><IconExternal size={12} /></a>
            )}
          </div>
        </dl>
      </Collapse>
    </li>
  );
}

export default function LeaderboardModelPage() {
  const tx = useTranslate();
  const d = useLoaderData<typeof loader>();
  const [params] = useSearchParams();
  // The server page is shared by every ?from= (a CDN caches it once), so the board to return
  // to is applied after hydration; server HTML and the first client render both say "总榜".
  const [fromParam, setFromParam] = useState<string | null>(null);
  useEffect(() => setFromParam(params.get("from")), [params]);
  const from = fromParam && (LEADERBOARD_PUBLIC_BOARDS as readonly string[]).includes(fromParam) ? fromParam : "overall";
  const { model, price, overall } = d;
  const withScores = d.categories.filter((c) => c.score !== null).length;
  return (
    <div className="pb-12">
      <Deck light="gold"
        compact
        label={model.name}
        kicker={<Link to={withAt(boardHref(from), d.at)} className="inline-flex min-h-11 -my-2.5 items-center gap-1 hover:text-[var(--heat-hi)] lg:my-0 lg:min-h-0"><IconArrowLeft size={14} /><Text value="返回" />{tx(LEADERBOARD_BOARD_LABELS[from as keyof typeof LEADERBOARD_BOARD_LABELS])}<Text value="榜" /></Link>}
        title={<span className="inline-flex items-center gap-3 sm:gap-4"><BrandMark brand={model.brand} size={44} className="shrink-0" />{model.name}</span>}
        description={<span className="num">{model.provider ?? "—"} · {model.releasedAt ? tx("{0} 发布", model.releasedAt) : tx("发布日期待核实")} · {d.retired ? tx("已不在最新榜单，以下是 {0} 那一轮的成绩", beijingDate(d.run.generatedAt)) : <>{tx(shortStamp(d.run.generatedAt))}<Text value="更新" /></>}</span>}
        aside={
          <span className="flex flex-col items-start lg:items-end">
            <span className="font-mono text-[12px] text-[var(--deck-dim)]"><Text value="综合共识指数 ·" />{overall.rank === null ? tx("未进入综合榜") : overall.onBoard ? tx("综合榜第 {0} 名", overall.rank) : tx("综合榜前 30 名之外")}
            </span>
            <span className="deck-figure text-[64px] sm:text-[96px] lg:text-[120px]">{overall.score !== null ? overall.score.toFixed(1) : "—"}</span>
          </span>
        }
      />

      <section className="mt-6 grid grid-cols-2 gap-x-4 gap-y-6 border-y border-line py-6 lg:grid-cols-4" aria-label={tx("模型概览")}>
        <Stat label={tx("分类成绩")}>
          {withScores}
          <small className="ml-1 font-sans text-[12px] font-normal text-ink-4"><Text value="/ 4 项分类" /></small>
        </Stat>
        <Stat label={tx("已有成绩")}>
          {d.metricCount}
          <small className="ml-1 font-sans text-[12px] font-normal text-ink-4"><Text value="项评测" /></small>
        </Stat>
        <Stat label={tx("上下文窗口")}>
          {tx(tokensWan(model.contextWindowTokens))}
          <small className="ml-1 font-sans text-[12px] font-normal text-ink-4">Token</small>
        </Stat>
        <Stat
          label={d.at ? tx("API 输入 / 输出 · 当前价 · 每百万 Token") : tx("API 输入 / 输出 · 每百万 Token")}
          foot={
            price ? (
              <span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                {price.cachedCny !== null && <span className="num"><Text value="缓存" />{yuan(price.cachedCny)}</span>}
                {price.currency === "USD" && (
                  <span className="num text-ink-4"><Text value="原价" />{listPrice(price.input, "USD")} / {listPrice(price.output, "USD")}
                  </span>
                )}
                {price.officialUrl && (
                  <a href={price.officialUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 -my-2.5 items-center gap-0.5 text-accent hover:text-accent-ink lg:my-0 lg:min-h-0"><Text value="价格来源" /><IconArrowUpRight size={12} />
                  </a>
                )}
              </span>
            ) : (
              tx("暂无价格")
            )
          }
        >
          {price ? `${yuan(price.inputCny)} / ${yuan(price.outputCny)}` : <span className="font-sans text-[16px] font-normal text-ink-4"><Text value="待核验" /></span>}
        </Stat>
      </section>

      <Capability d={d} from={from} />
      <Stability d={d} />

      <section className="mt-12">
        <SectionHead title={tx("每一项成绩，都有来处。")} sub={tx("下面是该模型的公开汇总成绩。展开可查看运行配置与采用方式。")} />
        {d.evidence.map((g) => (
          <div key={g.key} className="mt-6">
            <h3 className="flex items-baseline gap-2 text-[14px] font-semibold text-ink">
              {g.name}
              <span className="num text-[12px] font-normal text-ink-4">{g.items.length}<Text value="项" /></span>
            </h3>
            <ul className="mt-2.5 divide-y divide-line-soft border-y border-line">
              {g.items.map((it) => (
                <EvidenceRow key={it.sourceKey} it={it} />
              ))}
            </ul>
          </div>
        ))}
        {d.unmeasured.length > 0 && (
          <div className="mt-6">
            <h3 className="text-[14px] font-semibold text-ink"><Text value="没有测到的计分评测" /></h3>
            <p className="mt-1 text-[13px] text-ink-3"><Text value="这些评测没有公开该模型的成绩，缺测不记零分。" /></p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              {d.unmeasured.map((u) => (
                <Link key={u.key} to={`/leaderboard/sources/${u.key}`} className="chip min-h-11 px-3.5 lg:min-h-0 lg:px-2.5">
                  {u.name}
                </Link>
              ))}
            </div>
          </div>
        )}
      </section>

      {(d.priceComparisons?.length ?? 0) > 0 && (
        <section className="mt-10 border-t border-line pt-6">
          <h2 className="text-[16px] font-semibold text-ink"><Text value="同级模型 API 价格对比" /></h2>
          <p className="mt-1 text-[13px] text-ink-3"><Text value="查看该模型与榜单前列模型在每次调用成本与共同评测上的逐项对比。" /></p>
          <ul className="mt-3 flex flex-wrap gap-2">
            {d.priceComparisons!.map((c) => (
              <li key={c.pair}>
                <Link to={`/pricing/compare/${c.pair}`} className="chip min-h-11 px-3.5 hover:border-accent hover:text-accent lg:min-h-0 lg:px-2.5">
                  {tx("{0} 与 {1}", model.name, c.model.name)}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="mt-10 border-t border-line pt-6">
        <h2 className="text-[16px] font-semibold text-ink"><Text value="还有一些未知" /></h2>
        <p className="mt-1.5 text-[13px] leading-relaxed text-ink-3"><Text value="缺失的评测不会记成零分。模型的名次会随新证据变化，分数相近时不宜过度解读细小差距。" /></p>
        <Link to="/leaderboard/rules" className="mt-1 inline-flex min-h-11 items-center gap-1 text-[13px] font-medium text-accent hover:text-accent-ink lg:mt-2.5 lg:min-h-0"><Text value="了解计算方法 →" /></Link>
      </section>

      <SubscribeCta source="leaderboard_inline" sample={{ to: "/daily" }} />
    </div>
  );
}
