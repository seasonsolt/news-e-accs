import { Link } from "@aihot/web/lib/navigation";
import { localeFromMatches, Text, translate, useTranslate } from "@aihot/web/lib/i18n";
import type { ReactNode } from "react";
import { redirect, useLoaderData } from "react-router";
import type { LoaderFunctionArgs, MetaArgs } from "react-router";
import type { LbCompareBenchmark, LbCompareResponse, LbCompareSide } from "@aihot/leaderboard/contracts";
import { loadOr404 } from "@aihot/web/lib/api.server";
import { localePath, requestLocale } from "@aihot/web/lib/locale";
import { breadcrumbLd, pageMeta } from "@aihot/web/lib/seo";
import { BrandMark } from "@aihot/web/components/BrandMark";
import { Deck } from "@aihot/web/components/shell/Deck";
import { SubscribeCta } from "@aihot/web/features/subscribe/SubscribeCta";
import { listPrice, tokensShort, tokensWan, usd } from "../features/format";
import { PRESETS, requestCost, times } from "../features/pricing";
import { IconArrowLeft, IconArrowRight, IconExternal } from "@aihot/web/components/icons";

export async function loader({ params, request }: LoaderFunctionArgs) {
  const pair = params.pair ?? "";
  const body = await loadOr404<LbCompareResponse>(`/api/site/leaderboard/pricing/compare/${encodeURIComponent(pair)}`, { request, signal: request.signal });
  // One address per pair: the slugs in alphabetical order.
  if (body.pair !== pair) throw redirect(localePath(`/pricing/compare/${body.pair}`, requestLocale(request)), 301);
  return body;
}

type Tx = (message: string, ...values: unknown[]) => string;

/** The chat-message preset's costs, cheaper side first: the comparison's one-line answer. */
function chatSummary(tx: Tx, [a, b]: LbCompareResponse["sides"]): string {
  const chat = PRESETS[0];
  const ca = requestCost(a.row, chat.input, chat.output)!;
  const cb = requestCost(b.row, chat.input, chat.output)!;
  if (ca === cb) return tx("按一次聊天消息（{0} 输入、{1} 输出）计算，两者每次都是 {2}。", tokensShort(chat.input), tokensShort(chat.output), usd(ca));
  const [cheap, dear] = ca < cb ? [[a, ca], [b, cb]] as const : [[b, cb], [a, ca]] as const;
  return tx("按一次聊天消息（{0} 输入、{1} 输出）计算，{2} 每次 {3}，{4} 每次 {5}，前者便宜约 {6} 倍。",
    tokensShort(chat.input), tokensShort(chat.output), cheap[0].row.model.name, usd(cheap[1]), dear[0].row.model.name, usd(dear[1]), times(dear[1] / cheap[1]));
}

function rankSummary(tx: Tx, [a, b]: LbCompareResponse["sides"]): string | null {
  const [ra, rb] = [a.row.rank, b.row.rank];
  if (ra !== null && rb !== null) return tx("综合榜上 {0} 排第 {1}，{2} 排第 {3}。", a.row.model.name, ra, b.row.model.name, rb);
  const ranked = ra !== null ? a : rb !== null ? b : null;
  if (!ranked) return null;
  return tx("综合榜上 {0} 排第 {1}，{2} 不在榜单前列。", ranked.row.model.name, ranked.row.rank, (ranked === a ? b : a).row.model.name);
}

interface CompareFaqItem {
  question: string;
  answer: string;
}

function tallyBenchmarks(benchmarks: LbCompareBenchmark[]) {
  let winsA = 0;
  let winsB = 0;
  let ties = 0;
  for (const row of benchmarks) {
    if (row.winner === "a") winsA += 1;
    else if (row.winner === "b") winsB += 1;
    else if (row.winner === "tie") ties += 1;
  }
  return { winsA, winsB, ties, total: benchmarks.length };
}

/** Live-data Q&As rendered both on the page and as FAQPage JSON-LD. */
function buildCompareFaq(tx: Tx, data: LbCompareResponse): CompareFaqItem[] {
  const [a, b] = data.sides;
  const nameA = a.row.model.name;
  const nameB = b.row.model.name;
  const chat = PRESETS[0];
  const ca = requestCost(a.row, chat.input, chat.output)!;
  const cb = requestCost(b.row, chat.input, chat.output)!;
  const priceLine = tx("每百万 Token：{0} 输入 {1}、输出 {2}；{3} 输入 {4}、输出 {5}。",
    nameA, usd(a.row.usd.input), usd(a.row.usd.output), nameB, usd(b.row.usd.input), usd(b.row.usd.output));

  const items: CompareFaqItem[] = [
    {
      question: tx("{0} 和 {1} 哪个 API 更便宜？", nameA, nameB),
      answer: `${priceLine}${chatSummary(tx, data.sides)}`,
    },
  ];

  const benchmarks = data.benchmarks ?? [];
  const tally = tallyBenchmarks(benchmarks);
  const rankLine = rankSummary(tx, data.sides);
  if (rankLine || tally.total > 0) {
    const benchLine = tally.total > 0
      ? tx("在 {0} 项双方共同参评的公开基准中，{1} 领先 {2} 项，{3} 领先 {4} 项，持平 {5} 项。",
          tally.total, nameA, tally.winsA, nameB, tally.winsB, tally.ties)
      : "";
    items.push({
      question: tx("{0} 和 {1} 谁的评测成绩更高？", nameA, nameB),
      answer: [rankLine, benchLine].filter(Boolean).join(""),
    });
  }

  const ra = a.row.rank;
  const rb = b.row.rank;
  let choice: string;
  if (ca === cb) {
    choice = ra !== null && rb !== null && ra !== rb
      ? tx("两者按量调用成本相同；综合榜上 {0} 排第 {1}、高于 {2}（第 {3}），常规任务优先选 {0}。",
          ra < rb ? nameA : nameB, Math.min(ra, rb), ra < rb ? nameB : nameA, Math.max(ra, rb))
      : tx("两者按量调用成本相同，建议结合上方各分项评测和上下文窗口按具体任务选择。");
  } else {
    const aCheaper = ca < cb;
    const cheap = aCheaper ? a : b;
    const dear = aCheaper ? b : a;
    const ratio = times(Math.max(ca, cb) / Math.min(ca, cb));
    const rc = cheap.row.rank;
    const rd = dear.row.rank;
    if (rc !== null && rd !== null && rc < rd) {
      choice = tx("{0} 在综合榜上排名更高（#{1} 对比 #{2}），同时聊天场景便宜约 {3} 倍，综合性价比更占优。",
        cheap.row.model.name, rc, rd, ratio);
    } else if (rc !== null && rd !== null && rd < rc) {
      choice = tx("追求最高质量可选 {0}（综合榜 #{1}）；重视成本控制可选 {2}（综合榜 #{3}），聊天场景便宜约 {4} 倍。",
        dear.row.model.name, rd, cheap.row.model.name, rc, ratio);
    } else {
      choice = tx("预算敏感或高并发场景优先选 {0}（便宜约 {1} 倍）；对特定专项能力有要求时，对照上方实测分项成绩再决定。",
        cheap.row.model.name, ratio);
    }
  }
  items.push({
    question: tx("{0} 与 {1} 应该怎么选？", nameA, nameB),
    answer: choice,
  });

  const verified = [a.row.price.verifiedOn, b.row.price.verifiedOn].filter((d): d is string => Boolean(d)).sort().at(-1);
  items.push({
    question: tx("这里的价格和评测数据如何更新？"),
    answer: verified
      ? tx("API 价格与公开模型榜每天同步四次，当前页最新核对日期为 {0}。价格优先采用 OpenRouter 标准按量付费价（未收录模型保留厂商官方价），评测成绩来自多源公开基准的共识榜。", verified)
      : tx("API 价格与公开模型榜每天同步四次。价格优先采用 OpenRouter 标准按量付费价（未收录模型保留厂商官方价），评测成绩来自多源公开基准的共识榜。"),
  });

  return items;
}

export function meta({ matches, loaderData }: MetaArgs<typeof loader>) {
  const locale = localeFromMatches(matches ?? []);
  const tx: Tx = (message, ...values) => translate(locale, message, ...values);
  if (!loaderData) return pageMeta({ title: "页面不存在", path: "/pricing", noindex: true }, locale);
  const [a, b] = loaderData.sides;
  const path = `/pricing/compare/${loaderData.pair}`;
  const title = tx("{0} 与 {1} API 价格对比", a.row.model.name, b.row.model.name);
  const faq = buildCompareFaq(tx, loaderData);
  const jsonLd: Record<string, unknown>[] = [
    breadcrumbLd([
      { name: tx("模型榜"), path: "/leaderboard" },
      { name: tx("API 价格"), path: "/pricing" },
      { name: title, path },
    ]),
  ];
  if (faq.length) {
    jsonLd.push({
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: faq.map((item) => ({
        "@type": "Question",
        name: item.question,
        acceptedAnswer: {
          "@type": "Answer",
          text: item.answer,
        },
      })),
    });
  }
  return pageMeta({
    noindex: !loaderData.featured,
    title: tx("{0} 与 {1} API 价格对比 2026：每次调用成本", a.row.model.name, b.row.model.name),
    rawTitle: true,
    description: `${tx("每百万 Token：{0} 输入 {1}、输出 {2}；{3} 输入 {4}、输出 {5}。", a.row.model.name, usd(a.row.usd.input), usd(a.row.usd.output), b.row.model.name, usd(b.row.usd.input), usd(b.row.usd.output))}${chatSummary(tx, loaderData.sides)}`,
    path,
    jsonLd,
  }, locale);
}

export function headers() {
  return { "Cache-Control": "public, max-age=0, s-maxage=600, stale-while-revalidate=600" };
}

function ModelHead({ side }: { side: LbCompareSide }) {
  const { model, hasPage } = side.row;
  return (
    <span className="inline-flex max-w-full items-center justify-end gap-1.5 sm:gap-2">
      <BrandMark brand={model.brand} size={20} className="shrink-0 max-sm:hidden" />
      {hasPage ? <Link to={`/leaderboard/${model.slug}`} className="inline-flex min-h-11 items-center text-right font-semibold text-ink hover:text-accent lg:min-h-0">{model.name}</Link> : <span className="font-semibold text-ink">{model.name}</span>}
    </span>
  );
}

function PriceCell({ side, field }: { side: LbCompareSide; field: "input" | "output" | "cached" }) {
  const tx = useTranslate();
  const { usd: converted, price } = side.row;
  return (
    <td className="py-2.5 pl-3 text-right align-top">
      <span className="num block text-ink">{usd(converted[field])}</span>
      {price.currency === "CNY" && price[field] !== null && <span className="num block text-[12px] text-ink-4">{tx("标价 {0}", listPrice(price[field], "CNY"))}</span>}
    </td>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <tr className="border-b border-line-soft last:border-0">
      <th scope="row" className="py-2.5 text-left align-top font-normal text-ink-3"><Text value={label} /></th>
      {children}
    </tr>
  );
}

function SpecTable({ sides }: { sides: LbCompareResponse["sides"] }) {
  const tx = useTranslate();
  const rank = (r: number | null) => (r !== null ? `#${r}` : "—");
  return (
    <div className="mt-4 overflow-x-auto overscroll-x-contain">
      <table className="w-full table-fixed text-[13px] sm:table-auto">
        <thead className="text-[12px] text-ink-4">
          <tr className="border-b border-line">
            <th className="w-[34%] py-2 text-left font-medium sm:w-auto"><Text value="美元 / 每百万 Token" /></th>
            {sides.map((s) => <th key={s.row.model.slug} className="w-[33%] py-2 pl-2 text-right font-medium sm:w-auto sm:pl-3"><ModelHead side={s} /></th>)}
          </tr>
        </thead>
        <tbody>
          <Row label="输入">{sides.map((s) => <PriceCell key={s.row.model.slug} side={s} field="input" />)}</Row>
          <Row label="输出">{sides.map((s) => <PriceCell key={s.row.model.slug} side={s} field="output" />)}</Row>
          <Row label="缓存输入">{sides.map((s) => <PriceCell key={s.row.model.slug} side={s} field="cached" />)}</Row>
          <Row label="厂商">{sides.map((s) => <td key={s.row.model.slug} className="py-2.5 pl-2 text-right text-ink-2 sm:pl-3">{s.row.model.provider ?? "—"}</td>)}</Row>
          {sides.some((s) => s.contextWindowTokens) && <Row label="上下文窗口">{sides.map((s) => <td key={s.row.model.slug} className="num py-2.5 pl-2 text-right text-ink-2 sm:pl-3">{s.contextWindowTokens ? tx(tokensWan(s.contextWindowTokens)) : "—"}</td>)}</Row>}
          <Row label="上线日期">{sides.map((s) => <td key={s.row.model.slug} className="num py-2.5 pl-2 text-right text-ink-2 sm:pl-3">{s.row.model.releasedAt ?? "—"}</td>)}</Row>
          {sides[0].boards.map((board, i) => (
            <tr key={board.key} className="border-b border-line-soft last:border-0">
              <th scope="row" className="py-2.5 text-left align-top font-normal text-ink-3">
                <Link to={board.href} className="inline-flex min-h-11 -my-2 items-center hover:text-accent lg:my-0 lg:min-h-0">{tx("{0}排名", board.name)}</Link>
              </th>
              {sides.map((s) => <td key={s.row.model.slug} className="num py-2.5 pl-2 text-right text-ink-2 sm:pl-3">{rank(s.boards[i]!.rank)}</td>)}
            </tr>
          ))}
          <Row label="核对日期">{sides.map((s) => <td key={s.row.model.slug} className="num py-2.5 pl-2 text-right text-ink-4 sm:pl-3">{s.row.price.verifiedOn ?? "—"}</td>)}</Row>
          <Row label="价格来源">
            {sides.map((s) => (
              <td key={s.row.model.slug} className="py-2.5 pl-2 text-right sm:pl-3">
                {s.row.price.officialUrl ? <a href={s.row.price.officialUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 -my-2 items-center gap-1 text-ink-3 hover:text-accent lg:my-0 lg:min-h-0"><Text value="价格来源" /><IconExternal size={12} /></a> : "—"}
              </td>
            ))}
          </Row>
        </tbody>
      </table>
    </div>
  );
}

function BenchmarkTable({ sides, benchmarks }: { sides: LbCompareResponse["sides"]; benchmarks: LbCompareBenchmark[] }) {
  const tx = useTranslate();
  const [a, b] = sides;
  const tally = tallyBenchmarks(benchmarks);
  return (
    <section className="mt-10">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[18px] font-bold text-ink"><Text value="公开评测正面对比" /></h2>
        <p className="num text-[13px] text-ink-3">
          {tx("{0} 胜 {1} 项 · {2} 胜 {3} 项 · 平 {4} 项", a.row.model.name, tally.winsA, b.row.model.name, tally.winsB, tally.ties)}
        </p>
      </div>
      <p className="mt-1 text-[13px] text-ink-3"><Text value="列出双方共同参加的计分基准成绩（按权重从高到低排列），绿色标注该项领先方。" /></p>
      <div className="mt-4 overflow-x-auto overscroll-x-contain">
        <table className="w-full table-fixed text-[13px] sm:table-auto">
          <thead className="text-[12px] text-ink-4">
            <tr className="border-b border-line">
              <th className="w-[46%] py-2 text-left font-medium sm:w-auto"><Text value="评测来源" /></th>
              <th className="hidden py-2 pl-3 text-left font-medium sm:table-cell"><Text value="维度" /></th>
              <th className="w-[27%] py-2 pl-2 text-right font-medium sm:w-auto sm:pl-3"><span className="block truncate">{a.row.model.name}</span></th>
              <th className="w-[27%] py-2 pl-2 text-right font-medium sm:w-auto sm:pl-3"><span className="block truncate">{b.row.model.name}</span></th>
            </tr>
          </thead>
          <tbody>
            {benchmarks.map((row) => (
              <tr key={row.sourceKey} className="border-b border-line-soft last:border-0">
                <th scope="row" className="py-2.5 text-left font-normal">
                  <Link to={`/leaderboard/sources/${row.sourceKey}`} className="inline-flex min-h-11 -my-2 items-center text-ink-2 hover:text-accent lg:my-0 lg:min-h-0">{row.sourceName}</Link>
                  {row.groupName && <span className="block text-[12px] text-ink-4 sm:hidden">{row.groupName}</span>}
                </th>
                <td className="hidden py-2.5 pl-3 text-[12px] text-ink-4 sm:table-cell">{row.groupName || "—"}</td>
                <td className={`num py-2.5 pl-2 text-right sm:pl-3 ${row.winner === "a" ? "font-semibold text-emerald-700 dark:text-emerald-300" : "text-ink-2"}`}>{row.scoreA}</td>
                <td className={`num py-2.5 pl-2 text-right sm:pl-3 ${row.winner === "b" ? "font-semibold text-emerald-700 dark:text-emerald-300" : "text-ink-2"}`}>{row.scoreB}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function CostTable({ sides }: { sides: LbCompareResponse["sides"] }) {
  const tx = useTranslate();
  return (
    <>
      <ul className="mt-4 divide-y divide-line border-y border-line sm:hidden">
        {PRESETS.map((p) => {
          const costs = sides.map((s) => requestCost(s.row, p.input, p.output)!);
          const [lo, hi] = [Math.min(...costs), Math.max(...costs)];
          const cheaper = sides[costs.indexOf(lo)]!.row.model.name;
          return (
            <li key={p.key} className="py-3.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-semibold text-[14px] text-ink">{tx(p.label)}</span>
                <span className="num text-[12px] text-ink-4">{tx("{0} 输入 / {1} 输出", tokensShort(p.input), tokensShort(p.output))}</span>
              </div>
              <dl className="mt-2.5 grid grid-cols-2 gap-3 rounded-control bg-bg-sunk/60 px-3 py-2 text-[12px]">
                {costs.map((c, i) => (
                  <div key={sides[i]!.row.model.slug} className="min-w-0">
                    <dt className="truncate text-ink-4">{sides[i]!.row.model.name}</dt>
                    <dd className="num mt-0.5 text-[16px] font-semibold text-ink">{usd(c)}</dd>
                    <dd className="num text-[12px] text-ink-4">{tx("每千次 {0}", usd(c * 1000))}</dd>
                  </div>
                ))}
              </dl>
              <p className="mt-2 text-[12px] font-medium text-accent">{lo === hi ? tx("相同") : tx("{0} 便宜 {1} 倍", cheaper, times(hi / lo))}</p>
            </li>
          );
        })}
      </ul>
      <div className="table-scroll mt-4 hidden overflow-x-auto overscroll-x-contain sm:block">
        <table className="w-full min-w-[560px] text-[13px]">
          <thead className="text-[12px] text-ink-4">
            <tr className="border-b border-line">
              <th className="py-2 text-left font-medium"><Text value="用量" /></th>
              {sides.map((s) => <th key={s.row.model.slug} className="py-2 pl-3 text-right font-medium">{s.row.model.name}</th>)}
              <th className="py-2 pl-3 text-right font-medium"><Text value="差距" /></th>
            </tr>
          </thead>
          <tbody>
            {PRESETS.map((p) => {
              const costs = sides.map((s) => requestCost(s.row, p.input, p.output)!);
              const [lo, hi] = [Math.min(...costs), Math.max(...costs)];
              const cheaper = sides[costs.indexOf(lo)]!.row.model.name;
              return (
                <tr key={p.key} className="border-b border-line-soft last:border-0">
                  <td className="py-2.5 align-top">
                    <span className="block text-ink-2">{tx(p.label)}</span>
                    <span className="num block text-[12px] text-ink-4">{tx("{0} 输入 / {1} 输出", tokensShort(p.input), tokensShort(p.output))}</span>
                  </td>
                  {costs.map((c, i) => (
                    <td key={sides[i]!.row.model.slug} className="py-2.5 pl-3 text-right align-top">
                      <span className="num block text-ink">{usd(c)}</span>
                      <span className="num block text-[12px] text-ink-4">{tx("每千次 {0}", usd(c * 1000))}</span>
                    </td>
                  ))}
                  <td className="py-2.5 pl-3 text-right align-top text-ink-2">{lo === hi ? tx("相同") : tx("{0} 便宜 {1} 倍", cheaper, times(hi / lo))}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Related({ side }: { side: LbCompareSide }) {
  const tx = useTranslate();
  if (!side.related.length) return null;
  return (
    <div className="min-w-0">
      <h3 className="text-[14px] font-semibold text-ink">{tx("{0} 与其他模型", side.row.model.name)}</h3>
      <ul className="mt-2 space-y-0.5 text-[14px] lg:space-y-1.5 lg:text-[13px]">
        {side.related.map((r) => (
          <li key={r.pair}>
            <Link to={`/pricing/compare/${r.pair}`} className="inline-flex min-h-11 items-center text-ink-3 hover:text-accent lg:min-h-0">{tx("{0} 与 {1}", side.row.model.name, r.model.name)}</Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function PricingComparePage() {
  const tx = useTranslate();
  const data = useLoaderData<typeof loader>();
  const [a, b] = data.sides;
  const ranks = rankSummary(tx, data.sides);
  const benchmarks = data.benchmarks ?? [];
  const faq = buildCompareFaq(tx, data);
  return (
    <div className="pb-12">
      <Deck light="gold"
        compact
        label={tx("API 价格对比")}
        kicker={<Link to="/pricing" className="inline-flex min-h-11 -my-2.5 items-center gap-1 hover:text-[var(--heat-hi)] lg:my-0 lg:min-h-0"><IconArrowLeft size={14} /><Text value="全部模型价格" /></Link>}
        title={tx("{0} 与 {1} API 价格对比", a.row.model.name, b.row.model.name)}
        description={chatSummary(tx, data.sides)}
      />
      <section className="mt-6 max-w-[720px] space-y-2 text-[14px] leading-relaxed text-ink-3">
        {ranks && <p>{ranks}</p>}
        <p><Text value="价格取自 OpenRouter 公开模型列表的标准按量付费价，输入按未命中缓存计算；OpenRouter 上没有的模型用厂商官方价，以人民币标价的按本轮汇率折算为美元。" /></p>
        <div className="flex flex-wrap gap-x-5 gap-y-1">
          <Link to="/pricing#calculator" className="inline-flex min-h-11 items-center gap-1 text-[13px] font-medium text-accent hover:text-accent-ink lg:min-h-0"><Text value="用计算器按自己的用量算" /><IconArrowRight size={13} /></Link>
          <Link to="/leaderboard" className="inline-flex min-h-11 items-center gap-1 text-[13px] font-medium text-accent hover:text-accent-ink lg:min-h-0"><Text value="查看模型榜排名" /><IconArrowRight size={13} /></Link>
          <Link to="/index/cost-of-intelligence" className="inline-flex min-h-11 items-center gap-1 text-[13px] font-medium text-accent hover:text-accent-ink lg:min-h-0"><Text value="同等能力的历史降价趋势" /><IconArrowRight size={13} /></Link>
        </div>
      </section>

      <section className="mt-10">
        <h2 className="text-[18px] font-bold text-ink"><Text value="价格与排名" /></h2>
        <SpecTable sides={data.sides} />
      </section>

      {benchmarks.length > 0 && <BenchmarkTable sides={data.sides} benchmarks={benchmarks} />}

      <section className="mt-10">
        <h2 className="text-[18px] font-bold text-ink"><Text value="按用量算每次调用成本" /></h2>
        <p className="mt-1 text-[13px] text-ink-3"><Text value="不含缓存折扣与批量优惠。" /></p>
        <CostTable sides={data.sides} />
      </section>

      {faq.length > 0 && (
        <section id="faq" className="mt-10">
          <h2 className="text-[18px] font-bold text-ink"><Text value="常见问题" /></h2>
          <dl className="mt-4 divide-y divide-line-soft rounded-card border border-line bg-surface">
            {faq.map((item) => (
              <div key={item.question} className="px-4 py-3.5 sm:px-5">
                <dt className="text-[14px] font-semibold text-ink">{item.question}</dt>
                <dd className="mt-1 text-[13px] leading-relaxed text-ink-3">{item.answer}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {(a.related.length > 0 || b.related.length > 0) && (
        <section className="mt-10">
          <h2 className="text-[18px] font-bold text-ink"><Text value="更多价格对比" /></h2>
          <div className="mt-4 grid gap-6 sm:grid-cols-2">
            <Related side={a} />
            <Related side={b} />
          </div>
        </section>
      )}

      <SubscribeCta
        source="leaderboard_inline"
        title="盯住主流模型的官方降价与版本迭代"
        body="模型官方调价、上下文计费变动与新版本发布，每天早上汇总成一封简报，每条附官方价格页出处。免费，确认后开始发送，随时一键退订。"
        sample={{ to: "/daily" }}
        sticky
      />
    </div>
  );
}
