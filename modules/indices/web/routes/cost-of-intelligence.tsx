// The cost-of-intelligence index (docs/plans/cost-of-intelligence.md): one stepped line per benchmark
// threshold (GPQA Diamond and FrontierMath v2), drawn on the server so crawlers read the numbers the
// chart shows. On the night ground of the menu pages: the headline figure, benchmark switcher, the chart
// with today's prices beside it, what a dollar buys, the steps of one threshold, live FAQ, then citing and method.
import { SITE } from "@aihot/site";
import { useMemo, useState, type ReactNode } from "react";
import { useLoaderData } from "react-router";
import type { CoiBenchmarkId, CoiPoint, CoiTier, CostOfIntelligence } from "@aihot/indices/contracts";
import { loadOr404 } from "@aihot/web/lib/api.server";
import { Link } from "@aihot/web/lib/navigation";
import { localeFromMatches, Text, translate, useLocale, useTranslate } from "@aihot/web/lib/i18n";
import { localePath } from "@aihot/web/lib/locale";
import { breadcrumbLd, pageMeta, siteUrl } from "@aihot/web/lib/seo";
import { CodeBlock, CopyButton } from "@aihot/web/features/agent/CodeBlock";
import { Deck } from "@aihot/web/components/shell/Deck";
import { Badge } from "@aihot/web/components/ui/Badge";
import { IconDownload, IconExternal } from "@aihot/web/components/icons";
import { SubscribeCta } from "@aihot/web/features/subscribe/SubscribeCta";

const PATH = "/index/cost-of-intelligence";
const CSV = "/api/site/indices/cost-of-intelligence.csv";
const FM_CSV = `${CSV}?benchmark=frontiermath`;
/** The chart as an image (backend/chart.ts): English unless ?lang=zh. */
const CHART = "/index/cost-of-intelligence.png";
const chartPath = (locale: string) => (locale === "zh" ? `${CHART}?lang=zh` : CHART);
/** The lines, in the inks of the page's light: apart in hue in any of them, and each named beside its line. The PNG keeps its own on paper. */
const LINE_COLORS = ["var(--ink)", "var(--ok)", "var(--amber)", "var(--hot)"];
const color = (i: number) => LINE_COLORS[i % LINE_COLORS.length]!;
/** A step that cut at least this much is named on the chart. */
const BIG_CUT = 0.85;

type Tx = (message: string, ...values: unknown[]) => string;

export async function loader({ request }: { request: Request }) {
  return loadOr404<CostOfIntelligence>("/api/site/indices/cost-of-intelligence", { request, signal: request.signal });
}

function usd(price: number): string {
  if (price >= 100) return `$${price.toFixed(0)}`;
  if (price >= 1) return `$${price.toFixed(2)}`;
  return `$${price.toPrecision(2)}`;
}

const pct = (threshold: number) => `${Math.round(threshold * 100)}%`;
const ratioText = (ratio: number) => (ratio >= 10 ? ratio.toFixed(0) : ratio.toFixed(1));
const hasFrontierMath = (data?: CostOfIntelligence | null) => Boolean(data?.frontierMath?.tiers.some((t) => t.points.length));

/** The tier with the longest record and a fall to show, for the headline. */
function leadTier(tiers: CoiTier[]): CoiTier | undefined {
  return tiers.find((t) => t.ratio);
}

interface FaqItem {
  question: string;
  answer: string;
}

/** Live-data FAQ rendered both on the page and as FAQPage JSON-LD (covering GPQA and FrontierMath for crawlers). */
function buildFaq(tx: Tx, data: CostOfIntelligence): FaqItem[] {
  const items: FaqItem[] = [];
  const lead = leadTier(data.tiers);
  const leadFirst = lead?.points[0];
  const leadNow = lead?.points.at(-1);
  if (lead && lead.ratio && leadFirst && leadNow) {
    let ans = lead.halvingMonths
      ? tx(
          "On GPQA Diamond ≥ {0} ({1} level), the cheapest first-party blended API price fell from {2} per million tokens ({3}) to {4} ({5}, {6}) — {7}× cheaper, halving roughly every {8} months.",
          pct(lead.threshold), lead.reference, usd(leadFirst.price), leadFirst.date, usd(leadNow.price), leadNow.model.name, leadNow.date, ratioText(lead.ratio), lead.halvingMonths.toFixed(1),
        )
      : tx(
          "On GPQA Diamond ≥ {0} ({1} level), the cheapest first-party blended API price fell from {2} per million tokens ({3}) to {4} ({5}, {6}) — {7}× cheaper.",
          pct(lead.threshold), lead.reference, usd(leadFirst.price), leadFirst.date, usd(leadNow.price), leadNow.model.name, leadNow.date, ratioText(lead.ratio),
        );
    const high = data.tiers.find((t) => t.key === "gpqa-75");
    const highFirst = high?.points[0];
    const highNow = high?.points.at(-1);
    if (high && high.ratio && high.halvingMonths && highFirst && highNow) {
      ans += tx(
        " At the higher GPQA ≥ {0} ({1} level) tier, prices dropped {2}× from {3} to {4} ({5}), halving every {6} months.",
        pct(high.threshold), high.reference, ratioText(high.ratio), usd(highFirst.price), usd(highNow.price), highNow.model.name, high.halvingMonths.toFixed(1),
      );
    }
    items.push({ question: tx("How fast are LLM API prices falling?"), answer: ans });
  }

  const gpqaParts = data.tiers.flatMap((tier) => {
    const now = tier.points.at(-1);
    return now
      ? [tx("GPQA ≥ {0} ({1} level): {2} at {3}/1M blended ({4} {5}/{6} input/output)", pct(tier.threshold), tier.reference, now.model.name, usd(now.price), now.currency, now.input, now.output)]
      : [];
  });
  if (gpqaParts.length) {
    items.push({
      question: tx("What is the cheapest model for GPT-4-level or o1-level intelligence right now?"),
      answer: tx("As of {0}, the cheapest first-party models by tier are: {1}.", data.pricesVerifiedOn ?? data.asOf, gpqaParts.join(tx("; "))),
    });
  }

  if (hasFrontierMath(data) && data.frontierMath) {
    const fm = data.frontierMath;
    const fmParts = fm.tiers.flatMap((tier) => {
      const first = tier.points[0];
      const now = tier.points.at(-1);
      if (!first || !now) return [];
      if (tier.ratio) {
        const halve = tier.halvingMonths ? tx(", halving every {0} months", tier.halvingMonths.toFixed(1)) : "";
        return [tx("FrontierMath ≥ {0} ({1} level): {2} → {3} ({4}, {5}× cheaper{6})", pct(tier.threshold), tier.reference, usd(first.price), usd(now.price), now.model.name, ratioText(tier.ratio), halve)];
      }
      return [tx("FrontierMath ≥ {0} ({1} level): {2} ({3})", pct(tier.threshold), tier.reference, usd(now.price), now.model.name)];
    });
    if (fmParts.length) {
      items.push({
        question: tx("How fast is the cost of frontier math reasoning (FrontierMath v2) falling?"),
        answer: tx("Across {0} priced models on Epoch AI's FrontierMath v2 (Tiers 1–3): {1}.", fm.modelCount, fmParts.join(tx("; "))),
      });
    }
  }

  items.push({
    question: tx("How is the blended API price per million tokens calculated?"),
    answer: tx(
      "Blended price equals (3 × input + 1 × output) ÷ 4 using each vendor's official first-party standard-tier list price (cache-miss input, shortest context, no batch or promotional discounts). Third-party hosted open weights are excluded so hosting discounts never appear as first-party price cuts.{0}",
      data.fx ? tx(" CNY prices are converted at {0} CNY/USD ({1}).", data.fx.rate.toFixed(4), data.fx.asOf) : "",
    ),
  });

  items.push({
    question: tx("Can I download the raw CSV data or query this index from an AI agent?"),
    answer: tx(
      "Yes. Both the GPQA Diamond CSV and FrontierMath v2 CSV are published under CC BY 4.0 with official source URLs for every step, alongside a 1200 × 630 embeddable PNG chart. AI agents can read the Markdown endpoint (/api/v1/agent/cost-of-intelligence) or call the {0} MCP tool.",
      "eacc_get_cost_of_intelligence",
    ),
  });

  return items;
}

export function meta({ matches, loaderData, data: legacyData }: { matches?: Array<{ id: string; data?: unknown }>; loaderData?: CostOfIntelligence; data?: CostOfIntelligence } = {}) {
  const data = loaderData ?? legacyData;
  const locale = localeFromMatches(matches ?? []);
  const tx: Tx = (message, ...values) => translate(locale, message, ...values);
  const title = tx("The cost of intelligence");
  const fmReady = hasFrontierMath(data);
  // The document title names what people search for (2026-11: "The cost of intelligence" had no impressions
  // in 90 days); the dataset and the page keep the index's own name.
  const description = tx("LLM API price per million tokens over time: the cheapest price for GPT-4-level, o1-level and frontier math AI, tracked since 2023 by GPQA Diamond and FrontierMath v2, with sources and CSVs.");
  const gpqaDataset = {
    "@type": "Dataset",
    name: "Epoch AI GPQA Diamond benchmark",
    description: "Epoch AI's results for AI models on GPQA Diamond, 198 graduate-level multiple-choice questions in biology, chemistry and physics.",
    url: "https://epoch.ai/benchmarks/gpqa-diamond",
    creator: { "@type": "Organization", name: "Epoch AI", url: "https://epoch.ai" },
    license: "https://creativecommons.org/licenses/by/4.0/",
  };
  const fmDataset = {
    "@type": "Dataset",
    name: "Epoch AI FrontierMath v2 benchmark",
    description: "Epoch AI's results for AI models on FrontierMath Tiers 1–3, research-level mathematics problems designed to measure frontier reasoning.",
    url: data?.frontierMath?.source.url || "https://epoch.ai/benchmarks/frontiermath",
    creator: { "@type": "Organization", name: "Epoch AI", url: "https://epoch.ai" },
    license: "https://creativecommons.org/licenses/by/4.0/",
  };
  const gpqaDownload = {
    "@type": "DataDownload",
    name: "Cost of Intelligence — GPQA Diamond CSV",
    encodingFormat: "text/csv",
    contentUrl: `${siteUrl()}${CSV}`,
  };
  const fmDownload = {
    "@type": "DataDownload",
    name: "Cost of Intelligence — FrontierMath v2 CSV",
    encodingFormat: "text/csv",
    contentUrl: `${siteUrl()}${FM_CSV}`,
  };
  const faq = data ? buildFaq(tx, data) : [];
  const jsonLd: Record<string, unknown>[] = [
    breadcrumbLd([{ name: title, path: PATH }]),
    {
      "@context": "https://schema.org",
      "@type": "Dataset",
      name: title,
      description,
      url: `${siteUrl()}${PATH}`,
      creator: { "@type": "Organization", name: SITE.name, url: siteUrl() },
      license: "https://creativecommons.org/licenses/by/4.0/",
      ...(data ? { dateModified: data.asOf, temporalCoverage: `${data.tiers.flatMap((t) => t.points)[0]?.date ?? data.asOf}/${data.asOf}` } : {}),
      variableMeasured: fmReady
        ? ["Blended USD per million tokens (3:1 input:output)", "GPQA Diamond accuracy", "FrontierMath v2 accuracy"]
        : ["Blended USD per million tokens (3:1 input:output)", "GPQA Diamond accuracy"],
      // Google checks every nested Dataset like a top-level one: each needs its own description, creator and license.
      isBasedOn: fmReady ? [gpqaDataset, fmDataset] : gpqaDataset,
      distribution: fmReady ? [gpqaDownload, fmDownload] : gpqaDownload,
    },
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
    title: tx("AI Price per Token Over Time: The Cost of Intelligence Index"),
    description,
    path: PATH,
    image: chartPath(locale),
    jsonLd,
  }, locale);
}

export function headers() {
  return { "Cache-Control": "public, max-age=0, s-maxage=600, stale-while-revalidate=3600" };
}

/** Tokens a dollar buys at a price per million: 27K and 7.6M, or 2.7 万 and 762 万. */
function tokensPerDollar(price: number, locale: string): string {
  const n = 1e6 / price;
  if (locale === "zh") return n >= 1e8 ? `${(n / 1e8).toPrecision(3)} 亿` : n >= 1e4 ? `${Number((n / 1e4).toPrecision(3))} 万` : String(Math.round(n));
  return n >= 1e6 ? `${Number((n / 1e6).toPrecision(2))}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(Math.round(n));
}

function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="mono text-[12px] tracking-[0.14em] text-[color:var(--brass)]">{children}</p>;
}

function Swatch({ i, hollow = false }: { i: number; hollow?: boolean }) {
  return <span className="inline-block size-2.5 shrink-0 rounded-full border-2" style={{ borderColor: color(i), background: hollow ? "var(--bg)" : color(i) }} aria-hidden="true" />;
}

/** Whether every threshold with a fall lost nine tenths of its first price within a year of reaching it. */
function fallsFastEverywhere(tiers: CoiTier[]): boolean {
  const falling = tiers.filter((t) => t.points.length > 1);
  return falling.length > 1 && falling.every((t) => {
    const first = t.points[0]!;
    const yearOn = new Date(Date.parse(`${first.date}T00:00:00Z`) + 365 * 864e5).toISOString().slice(0, 10);
    return t.points.some((p) => p.date <= yearOn && p.price <= first.price / 10);
  });
}

/** A step's change from the one before it on the same line. */
function change(prev: CoiPoint | undefined, p: CoiPoint): string | null {
  if (!prev) return null;
  const delta = Math.round((p.price / prev.price - 1) * 100);
  return delta === 0 ? "0%" : delta < 0 ? `−${-delta}%` : `+${delta}%`;
}

const day = (date: string) => Date.parse(`${date}T00:00:00Z`);
const round = (v: number) => Math.round(v * 1000) / 1000;
/** $0.1, $0.3, $1, $3: one significant figure. */
const tickUsd = (v: number) => `$${Number(v.toPrecision(1))}`;

/** Where a tier's line stands on a date: its last step on or before it. */
function stepAt(tier: CoiTier, date: string): CoiPoint | null {
  let found: CoiPoint | null = null;
  for (const p of tier.points) if (p.date <= date) found = p;
  return found;
}

/** Both axes in percent of the plot box, shared by the chart and the steps' bars. */
function useScales(tiers: CoiTier[], asOf: string) {
  return useMemo(() => {
    const points = tiers.flatMap((t) => t.points);
    if (points.length === 0) return null;
    const dates = [...new Set(points.map((p) => p.date))].sort();
    const t0 = day(`${dates[0]!.slice(0, 4)}-01-01`);
    const t1 = day(asOf);
    // A sixth of a decade of air above and below the lines.
    const lo = Math.log10(Math.min(...points.map((p) => p.price))) - 0.18;
    const hi = Math.log10(Math.max(...points.map((p) => p.price))) + 0.18;
    // Rounded: the server's and the browser's Math.log10 can differ in the last digit, and the page must hydrate.
    const x = (date: string) => round(((day(date) - t0) / (t1 - t0)) * 100);
    const y = (price: number) => round(((hi - Math.log10(price)) / (hi - lo)) * 100);
    return { dates, x, y, lo, hi };
  }, [tiers, asOf]);
}

/**
 * Log-scale stepped lines with every label as page text, so the axes stay legible on a phone. The selected
 * threshold is drawn full; the biggest cuts are named where they happened. Pointing at the chart reads
 * every line on that date.
 */
function Chart({ tiers, asOf, benchShort, selected }: { tiers: CoiTier[]; asOf: string; benchShort: string; selected: number }) {
  const tx = useTranslate();
  const scales = useScales(tiers, asOf);
  const [active, setActive] = useState<number | null>(null);
  const geometry = useMemo(() => {
    if (!scales) return null;
    const { x, y, lo, hi } = scales;
    const ticks: Array<{ v: number; major: boolean }> = [];
    for (let e = Math.floor(lo); e <= Math.ceil(hi); e++) {
      for (const m of [1, 3]) {
        const v = m * 10 ** e;
        if (Math.log10(v) >= lo && Math.log10(v) <= hi) ticks.push({ v, major: m === 1 });
      }
    }
    const years: string[] = [];
    for (let year = Number(asOf.slice(0, 4)); x(`${year}-01-01`) >= 0; year--) years.unshift(String(year));
    // Each line's corners: right to the next step's date, then down (or up) to its price.
    const lines = tiers.map((tier) => {
      const out: Array<[number, number]> = [];
      tier.points.forEach((p, j) => {
        if (j > 0) out.push([x(p.date), out.at(-1)![1]]);
        out.push([x(p.date), y(p.price)]);
      });
      if (out.length) out.push([100, out.at(-1)![1]]);
      return out;
    });
    // Each line's deepest single cut, when it took off most of the price.
    const cuts = tiers.flatMap((tier, i) => {
      let best: { p: CoiPoint; prev: CoiPoint } | null = null;
      tier.points.forEach((p, j) => {
        const prev = tier.points[j - 1];
        if (prev && (!best || p.price / prev.price < best.p.price / best.prev.price)) best = { p, prev };
      });
      const cut = best as { p: CoiPoint; prev: CoiPoint } | null;
      return cut && cut.p.price / cut.prev.price <= 1 - BIG_CUT
        ? [{ i, key: tier.key, left: x(cut.p.date), top: (y(cut.prev.price) + y(cut.p.price)) / 2, name: cut.p.model.name, change: change(cut.prev, cut.p)! }]
        : [];
    });
    return { ticks, years, lines, cuts };
  }, [tiers, asOf, scales]);
  if (!scales || !geometry) return <p className="rounded-tile bg-bg-sunk px-4 py-8 text-center text-[13px] text-ink-4"><Text value="No prices yet." /></p>;
  const { dates, x, y } = scales;
  const { ticks, years, lines, cuts } = geometry;
  const date = active !== null ? dates[active] ?? null : null;
  const dim = (i: number) => (i === selected ? 1 : 0.32);
  const pick = (clientX: number, rect: DOMRect) => {
    const at = ((clientX - rect.left) / rect.width) * 100;
    let best = 0;
    dates.forEach((d, i) => {
      if (Math.abs(x(d) - at) < Math.abs(x(dates[best]!) - at)) best = i;
    });
    setActive(best);
  };
  const end = tiers[selected]?.points.at(-1);
  return (
    <div>
      <div className="relative h-[240px] pl-10 pr-2 sm:h-[340px] lg:h-[420px]">
        {ticks.map(({ v }) => (
          <span key={v} className="num absolute left-0 w-8 -translate-y-1/2 text-right text-[12px] leading-none text-ink-4" style={{ top: `${y(v)}%` }} aria-hidden="true">
            {tickUsd(v)}
          </span>
        ))}
        <div
          className="relative size-full touch-pan-y select-none rounded-mark outline-offset-4"
          role="group"
          aria-label={tx("Point at the chart, or use the left and right arrow keys, to read every line on a date.")}
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight") setActive((a) => Math.min(dates.length - 1, a === null ? dates.length - 1 : a + 1));
            else if (e.key === "ArrowLeft") setActive((a) => Math.max(0, a === null ? dates.length - 1 : a - 1));
            else if (e.key === "Escape") setActive(null);
            else return;
            e.preventDefault();
          }}
          onPointerMove={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
          onPointerDown={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
          onPointerLeave={(e) => e.pointerType === "mouse" && setActive(null)}
          onBlur={() => setActive(null)}
        >
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible" role="img" aria-label={tx("Cheapest price per million tokens by {0} threshold, log scale", benchShort)}>
            {ticks.map(({ v, major }) => (
              <line key={v} x1="0" x2="100" y1={y(v)} y2={y(v)} stroke={major ? "var(--line)" : "var(--line-soft)"} strokeDasharray={major ? undefined : "2 5"} vectorEffect="non-scaling-stroke" />
            ))}
            <line x1="0" x2="100" y1="100" y2="100" stroke="var(--line-strong)" vectorEffect="non-scaling-stroke" />
            {/* The selected line last, on top. */}
            {tiers.map((tier, i) => ({ tier, i })).sort((a, b) => Number(a.i === selected) - Number(b.i === selected)).map(({ tier, i }) => lines[i]!.length > 0 && (
              <path
                key={tier.key}
                d={`M${lines[i]!.map(([cx, cy]) => `${cx},${cy}`).join("L")}`}
                fill="none"
                stroke={color(i)}
                strokeWidth={i === selected ? 3.5 : 2}
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
                style={{ opacity: dim(i), transition: "opacity .25s" }}
              />
            ))}
          </svg>
          {/* Prices still awaiting a check: a hollow ring at their corner. */}
          {tiers.map((tier, i) => tier.points.filter((p) => !p.verified).map((p) => (
            <span
              key={`${tier.key}-${p.date}-${p.model.slug}`}
              className="pointer-events-none absolute size-[9px] -translate-x-1/2 -translate-y-1/2 rounded-full transition-opacity"
              style={{ left: `${x(p.date)}%`, top: `${y(p.price)}%`, opacity: dim(i), background: "var(--bg)", boxShadow: `0 0 0 2px ${color(i)}` }}
              aria-hidden="true"
            />
          )))}
          {/* Where each threshold was first reached, by what and at what price. */}
          {tiers.map((tier, i) => {
            const first = tier.points[0];
            return first && (
              <span key={tier.key} className="pointer-events-none absolute transition-opacity max-sm:hidden" style={{ left: `${x(first.date)}%`, top: `${y(first.price)}%`, opacity: dim(i) }} aria-hidden="true">
                <span className="absolute size-[9px] -translate-x-1/2 -translate-y-1/2 rounded-full" style={{ background: color(i) }} />
                <span className="absolute -translate-x-[6px] -translate-y-[calc(100%+8px)] whitespace-nowrap text-[12px] leading-none text-ink-2">
                  {first.model.name} · <b className="num font-medium">{usd(first.price)}</b>
                </span>
              </span>
            );
          })}
          {cuts.map((cut) => (
            <span
              key={cut.key}
              className={`pointer-events-none absolute -translate-y-1/2 whitespace-nowrap rounded-full border bg-[color:var(--bg)]/85 px-2.5 py-1 text-[12px] leading-none transition-opacity max-sm:hidden ${cut.left > 70 ? "-translate-x-[calc(100%+10px)]" : "translate-x-[10px]"}`}
              style={{ left: `${cut.left}%`, top: `${cut.top}%`, color: color(cut.i), borderColor: `${color(cut.i)}80`, opacity: cut.i === selected ? 1 : 0.55 }}
              aria-hidden="true"
            >
              {cut.name} <b className="num font-medium">{cut.change}</b>
            </span>
          ))}
          {/* Today's end of the selected line glows. */}
          {end && <span className="pointer-events-none absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full" style={{ left: "100%", top: `${y(end.price)}%`, background: "radial-gradient(circle, #fff3d6 0, var(--brass-hi) 35%, transparent 70%)", boxShadow: "0 0 18px 6px rgb(240 210 138 / .35)" }} aria-hidden="true" />}
          {date && (
            <>
              <span className="pointer-events-none absolute inset-y-0 w-px -translate-x-1/2 bg-line-strong" style={{ left: `${x(date)}%` }} />
              {tiers.map((tier, i) => {
                const p = stepAt(tier, date);
                return p && <span key={tier.key} className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-surface" style={{ left: `${x(date)}%`, top: `${y(p.price)}%`, background: color(i) }} />;
              })}
              <div
                className="pointer-events-none absolute top-0 z-10 hidden min-w-[220px] rounded-control border border-line bg-raised px-3 py-2 text-[12px] shadow-[var(--shadow-pop)] sm:block"
                style={x(date) > 55 ? { right: `calc(${100 - x(date)}% + 10px)` } : { left: `calc(${x(date)}% + 10px)` }}
              >
                <div className="num text-ink-4">{date}</div>
                <ul className="mt-1 space-y-1">
                  {tiers.map((tier, i) => {
                    const p = stepAt(tier, date);
                    if (!p) return null;
                    const fresh = p.date === date;
                    return (
                      <li key={tier.key} className="flex items-center gap-2 whitespace-nowrap">
                        <Swatch i={i} hollow={!p.verified} />
                        <span className="num w-9 text-ink-4">{`≥${pct(tier.threshold)}`}</span>
                        <span className={`min-w-0 flex-1 truncate ${fresh ? "font-semibold text-ink" : "text-ink-3"}`}>{p.model.name}</span>
                        <b className="num font-semibold text-ink">{usd(p.price)}</b>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </>
          )}
        </div>
      </div>
      <div className="relative ml-10 mr-2 mt-2.5 h-4" aria-hidden="true">
        {years.map((year) => {
          const left = x(`${year}-01-01`);
          return (
            <span key={year}>
              <span className="absolute -top-2.5 h-[5px] w-px bg-line-strong" style={{ left: `${left}%` }} />
              <span className={`num absolute whitespace-nowrap text-[12px] leading-none text-ink-4 ${left < 4 ? "" : "-translate-x-1/2"}`} style={{ left: `${left}%` }}>
                {year}
              </span>
            </span>
          );
        })}
        <span className="absolute right-0 text-[12px] leading-none text-[color:var(--brass-hi)]"><Text value="Today" /></span>
      </div>
      {date && (
        <div className="mt-3 rounded-control border border-line bg-raised px-3 py-2.5 text-[12px] sm:hidden" aria-live="polite">
          <div className="num font-medium text-ink-4">{date}</div>
          <ul className="mt-1.5 space-y-1">
            {tiers.map((tier, i) => {
              const p = stepAt(tier, date);
              if (!p) return null;
              const fresh = p.date === date;
              return (
                <li key={tier.key} className="flex items-center gap-2">
                  <Swatch i={i} hollow={!p.verified} />
                  <span className="num w-9 shrink-0 text-ink-4">{`≥${pct(tier.threshold)}`}</span>
                  <span className={`min-w-0 flex-1 truncate ${fresh ? "font-semibold text-ink" : "text-ink-3"}`}>{p.model.name}</span>
                  <b className="num shrink-0 font-semibold text-ink">{usd(p.price)}</b>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Switch between GPQA Diamond (since 2023) and FrontierMath v2 (research-level math, since 2025). */
function BenchmarkSwitcher({
  benchmark,
  gpqaCount,
  fmCount,
  onChange,
}: {
  benchmark: CoiBenchmarkId;
  gpqaCount: number;
  fmCount: number;
  onChange: (next: CoiBenchmarkId) => void;
}) {
  const tx = useTranslate();
  const options: Array<{ id: CoiBenchmarkId; label: string; meta: string }> = [
    { id: "gpqa", label: "GPQA Diamond", meta: `${tx("Graduate science")} · ${tx("{0} models", gpqaCount)}` },
    { id: "frontiermath", label: "FrontierMath v2", meta: `${tx("Research math")} · ${tx("{0} models", fmCount)}` },
  ];
  return (
    <div className="inline-flex flex-wrap gap-2" role="tablist" aria-label={tx("Benchmark")}>
      {options.map((opt) => {
        const active = benchmark === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt.id)}
            className={`tap-scale inline-flex min-h-11 items-center gap-2 rounded-control border px-3.5 py-1.5 text-left transition-colors lg:min-h-10 ${active ? "border-[color:var(--brass)]/65 bg-[color:var(--brass)]/15 text-ink" : "border-line bg-bg-sunk/40 text-ink-3 hover:border-line-strong hover:text-ink"}`}
          >
            <span className="text-[13px] font-semibold">{opt.label}</span>
            <span className="text-[12px] text-ink-4 max-sm:hidden">{opt.meta}</span>
          </button>
        );
      })}
    </div>
  );
}

/** The thresholds as buttons: choosing one draws its line full and lists its steps below. */
function TierPicker({ tiers, benchShort, selected, onSelect }: { tiers: CoiTier[]; benchShort: string; selected: number; onSelect: (i: number) => void }) {
  const tx = useTranslate();
  return (
    <div className="h-scroll-strip scroll-fade-x scrollbar-none flex max-w-full flex-nowrap gap-2 overflow-x-auto overscroll-x-contain pb-0.5 lg:flex-wrap lg:overflow-visible" role="group" aria-label={tx("Highlight a threshold")}>
      {tiers.map((tier, i) => (
        <button
          key={tier.key}
          type="button"
          aria-pressed={i === selected}
          onClick={() => onSelect(i)}
          className={`tap-scale inline-flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-3.5 text-[13px] transition-colors lg:min-h-10 ${i === selected ? "border-[color:var(--brass)]/60 bg-[color:var(--brass)]/15 text-ink" : "border-line text-ink-3 hover:border-line-strong hover:text-ink"}`}
        >
          <Swatch i={i} />
          {`${benchShort} ≥ ${pct(tier.threshold)}`}
          <span className="text-[12px] text-ink-3 max-sm:hidden">{tier.reference}</span>
        </button>
      ))}
    </div>
  );
}

/** Each threshold's price today, how much cheaper it is and how fast it halves. */
function Today({ tiers, benchShort, selected, onSelect }: { tiers: CoiTier[]; benchShort: string; selected: number; onSelect: (i: number) => void }) {
  const tx = useTranslate();
  return (
    <aside className="flex flex-col gap-2.5" aria-label={tx("Price falls by threshold")}>
      <p className="mono text-[12px] tracking-[0.12em] text-[color:var(--brass)]"><Text value="Today · per million tokens" /></p>
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-1">
        {tiers.map((tier, i) => {
          const now = tier.points.at(-1);
          return (
            <button
              key={tier.key}
              type="button"
              aria-pressed={i === selected}
              onClick={() => onSelect(i)}
              className={`rounded-tile border px-3 py-2.5 text-left transition-colors ${i === selected ? "border-[color:var(--brass)]/45 bg-[color:var(--brass)]/[.08]" : "border-line-soft hover:border-line"}`}
            >
              <span className="flex items-center gap-2 text-[12px] text-ink-3"><Swatch i={i} />{`${benchShort} ≥ ${pct(tier.threshold)}`}</span>
              <span className="mt-1 flex items-baseline justify-between gap-1.5 sm:gap-2">
                <span className="num text-[20px] leading-tight text-ink sm:text-[24px]">{now ? usd(now.price) : "—"}</span>
                {tier.ratio && <span className="font-display text-[20px] italic leading-none text-[color:var(--brass-hi)] sm:text-[24px]">{`${ratioText(tier.ratio)}×`}</span>}
              </span>
              {now && (
                <span className="mt-0.5 block truncate text-[12px] text-ink-4">
                  {now.model.name}{tier.halvingMonths ? ` · ${tx("Halves every {0} months", tier.halvingMonths.toFixed(1))}` : ""}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </aside>
  );
}

/** What a dollar bought when each threshold was first reached, and what it buys today. */
function DollarBuys({ tiers, benchShort }: { tiers: CoiTier[]; benchShort: string }) {
  const tx = useTranslate();
  const locale = useLocale();
  return (
    <section aria-labelledby="coi-dollar" className="mt-20">
      <Eyebrow><Text value="WHAT A DOLLAR BUYS" /></Eyebrow>
      <h2 id="coi-dollar" className="mt-2.5 font-display text-[24px] font-bold leading-snug text-ink sm:text-[36px] [&:lang(en)]:font-normal"><Text value="How much thinking one dollar buys" /></h2>
      <p className="mt-2 text-[14px] text-ink-3"><Text value="Tokens per US dollar at the cheapest price, when each threshold was first reached and today." /></p>
      <div className="mt-7 grid grid-cols-2 gap-x-5 gap-y-8 lg:grid-cols-4 lg:gap-x-8">
        {tiers.map((tier, i) => {
          const first = tier.points[0];
          const now = tier.points.at(-1);
          return first && now && (
            <article key={tier.key} className="border-t border-line pt-4">
              <p className="flex items-center gap-2 text-[13px] text-ink-2"><Swatch i={i} />{`${benchShort} ≥ ${pct(tier.threshold)}`}</p>
              <p className="mt-0.5 truncate text-[12px] text-ink-4">{tx("{0} level", tier.reference)}</p>
              <p className="mt-4 text-[12px] text-ink-4">{tx("First reached {0}", first.date.slice(0, 7))}</p>
              <p className="num text-[18px] text-ink-3">{tokensPerDollar(first.price, locale)}</p>
              <p className="mt-3 text-[12px] text-ink-4"><Text value="Today" /></p>
              <p className="font-display text-[28px] leading-none text-ink sm:text-[36px] lg:text-[48px]">{tokensPerDollar(now.price, locale)}</p>
              <p className="mt-1.5 text-[12px] text-ink-4"><Text value="tokens per dollar" /></p>
            </article>
          );
        })}
      </div>
    </section>
  );
}

/** Every step of one threshold: its date, model, a bar as long as its price on the chart's scale, and the cut. */
function Steps({ tiers, asOf, benchShort, csvHref, selected, onSelect }: { tiers: CoiTier[]; asOf: string; benchShort: string; csvHref: string; selected: number; onSelect: (i: number) => void }) {
  const tx = useTranslate();
  const scales = useScales(tiers, asOf);
  const tier = tiers[selected];
  if (!tier || !scales) return null;
  return (
    <section aria-labelledby="coi-steps" className="mt-20">
      <Eyebrow><Text value="EVERY STEP" /></Eyebrow>
      <div className="mt-2.5 flex flex-wrap items-end justify-between gap-4">
        <h2 id="coi-steps" className="font-display text-[24px] font-bold leading-snug text-ink sm:text-[36px] [&:lang(en)]:font-normal">{tx("Who brought down the price of {0}-level capability", tier.reference)}</h2>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={tx("Threshold")}>
          {tiers.map((t, i) => (
            <button
              key={t.key}
              type="button"
              aria-pressed={i === selected}
              onClick={() => onSelect(i)}
              className={`num tap-scale min-h-11 min-w-16 rounded-full border px-3.5 text-[13px] transition-colors lg:min-h-10 ${i === selected ? "text-accent-contrast" : "border-line text-ink-3 hover:border-line-strong hover:text-ink"}`}
              style={i === selected ? { background: color(i), borderColor: color(i) } : undefined}
            >
              {`≥ ${pct(t.threshold)}`}
            </button>
          ))}
        </div>
      </div>
      <ol className="mt-6 border-t border-line">
        {tier.points.map((p, j) => {
          const cut = change(tier.points[j - 1], p);
          return (
            <li key={`${p.date}-${p.model.slug}`} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-b border-line-soft py-3 sm:grid-cols-[100px_minmax(0,1.3fr)_minmax(0,1.6fr)_88px_64px]">
              <span className="num text-[13px] text-ink-4 max-sm:col-span-2">{p.date}</span>
              <span className="min-w-0">
                {p.model.hasPage ? (
                  <Link to={`/leaderboard/${p.model.slug}`} className="inline-flex min-h-11 -my-2 max-w-full items-center truncate text-[16px] font-medium text-ink transition-colors hover:text-[color:var(--brass-hi)] lg:my-0 lg:block lg:min-h-0">{p.model.name}</Link>
                ) : (
                  <span className="block truncate text-[16px] font-medium text-ink">{p.model.name}</span>
                )}
                <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[12px] text-ink-4">
                  {p.model.provider && <span>{p.model.provider}</span>}
                  <span className="num">{`${benchShort} ${pct(p.score)}`}</span>
                  <span className="num">{`${p.currency} ${p.input} / ${p.output}`}</span>
                  {!p.verified && <Badge tone="amber">{tx("unverified")}</Badge>}
                  {p.source && <a href={p.source} target="_blank" rel="noopener nofollow" className="inline-flex min-h-11 -my-2.5 items-center gap-1 text-ink-3 hover:text-[color:var(--brass-hi)] lg:my-0 lg:min-h-0"><Text value="Source" /><IconExternal size={12} /></a>}
                </span>
              </span>
              <span className="relative h-2 rounded-full bg-ink/[.06] max-sm:hidden" aria-hidden="true">
                <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${Math.max(2, 100 - scales.y(p.price))}%`, background: color(selected) }} />
              </span>
              <span className="num text-right text-[16px] text-ink">{usd(p.price)}</span>
              <span className={`num text-right text-[13px] max-sm:col-start-2 ${cut ? "text-[color:var(--ok)]" : "text-ink-4"}`}>{cut ?? tx("First")}</span>
            </li>
          );
        })}
      </ol>
      <p className="mt-3.5 text-[13px] text-ink-4">
        <Text value="Each row is a launch or a price cut, with where its official price was checked." />{" "}
        <a href={csvHref} className="inline-flex min-h-11 -my-2.5 items-center text-[color:var(--brass-hi)] hover:underline lg:my-0 lg:inline lg:min-h-0"><Text value="Download CSV" /></a>
      </p>
    </section>
  );
}

/** One quotable sentence per tier, with its numbers and dates. */
function findings(tx: Tx, tiers: CoiTier[], benchFull: string): Array<{ i: number; text: string }> {
  return tiers.flatMap((tier, i) => {
    const first = tier.points[0];
    const now = tier.points.at(-1);
    if (!first || !now || !tier.ratio) return [];
    const args = [benchFull, tier.reference, pct(tier.threshold), usd(first.price), first.date, usd(now.price), now.model.name, ratioText(tier.ratio)];
    return [{ i, text: tier.halvingMonths
      ? tx("Capability at {0} ≥ {2} ({1} level) cost {3} per million tokens on {4} and costs {5} now ({6}): {7}× cheaper, halving about every {8} months.", ...args, tier.halvingMonths.toFixed(1))
      : tx("Capability at {0} ≥ {2} ({1} level) cost {3} per million tokens on {4} and costs {5} now ({6}): {7}× cheaper.", ...args) }];
  });
}

/** Live-data FAQ section matching the FAQPage JSON-LD verbatim so crawlers index both benchmarks. */
function FaqSection({ items }: { items: FaqItem[] }) {
  if (!items.length) return null;
  return (
    <section id="faq" aria-labelledby="coi-faq" className="mt-20 scroll-mt-20">
      <Eyebrow><Text value="FREQUENTLY ASKED QUESTIONS" /></Eyebrow>
      <h2 id="coi-faq" className="mt-2.5 font-display text-[24px] font-bold leading-snug text-ink sm:text-[28px] [&:lang(en)]:font-normal"><Text value="Questions this index answers" /></h2>
      <dl className="mt-6 divide-y divide-line-soft border-y border-line">
        {items.map((item) => (
          <div key={item.question} className="py-4">
            <dt className="text-[14px] font-semibold leading-snug text-ink">{item.question}</dt>
            <dd className="mt-1.5 text-[14px] leading-relaxed text-ink-3">{item.answer}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** What another site needs to quote or embed the index, with the attribution CC BY asks for. */
function CiteAndEmbed({ data, tiers, benchFull, csvHref, url }: { data: CostOfIntelligence; tiers: CoiTier[]; benchFull: string; csvHref: string; url: string }) {
  const tx = useTranslate();
  const locale = useLocale();
  const fmReady = hasFrontierMath(data);
  const image = `${siteUrl()}${chartPath(locale)}`;
  const title = tx("The cost of intelligence");
  const embed = `<a href="${url}"><img src="${image}" alt="${title}: ${tx("Cheapest price per million tokens by GPQA threshold, log scale")}" width="1200" height="630"></a>\n<p>${tx("Source")}: <a href="${url}">${SITE.name}, ${title}</a> (CC BY 4.0)</p>`;
  const citation = `${SITE.name}. (${data.asOf.slice(0, 4)}). ${title}. ${tx("Retrieved {0}, from {1}", data.asOf, url)}`;
  const lines = findings(tx, tiers, benchFull);
  return (
    <section id="cite" aria-labelledby="coi-cite" className="min-w-0 scroll-mt-20">
      <Eyebrow><Text value="CITE AND EMBED" /></Eyebrow>
      <h2 id="coi-cite" className="mt-2.5 font-display text-[24px] font-bold leading-snug text-ink sm:text-[28px] [&:lang(en)]:font-normal"><Text value="Use these numbers" /></h2>
      <p className="mt-2 text-[13px] leading-relaxed text-ink-3">
        <Text value={fmReady ? "The index is free to quote, chart and republish under CC BY 4.0: credit it with a link to this page. The GPQA Diamond and FrontierMath v2 scores it rests on are Epoch AI's, also CC BY 4.0." : "The index is free to quote, chart and republish under CC BY 4.0: credit it with a link to this page. The GPQA Diamond scores it rests on are Epoch AI's, also CC BY 4.0."} />
      </p>
      <div className="mt-5 border-y border-line">
        <div className="flex items-center justify-between gap-3 border-b border-line-soft py-2.5">
          <h3 className="text-[14px] font-semibold text-ink"><Text value="Key figures" /><span className="num ml-2 text-[12px] font-normal text-ink-4">{tx("Updated {0}", data.asOf)}</span></h3>
          <CopyButton text={lines.map((l) => l.text).join("\n\n")} />
        </div>
        <ul className="divide-y divide-line-soft">
          {lines.map(({ i, text }) => (
            <li key={i} className="flex gap-3 py-3 text-[14px] leading-relaxed text-ink-2">
              <span className="mt-[7px]"><Swatch i={i} /></span>
              <span>{text}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2.5">
        <a href={csvHref} className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-accent px-4 text-[14px] font-semibold text-accent-contrast"><IconDownload size={14} /><Text value="Download CSV" /></a>
        {fmReady && (
          <a href={csvHref === FM_CSV ? CSV : FM_CSV} className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line-strong px-4 text-[14px] text-ink hover:border-[color:var(--brass)]">
            <IconDownload size={14} />
            <Text value={csvHref === FM_CSV ? "GPQA Diamond CSV" : "FrontierMath v2 CSV"} />
          </a>
        )}
        <a href={chartPath(locale)} target="_blank" rel="noopener" className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line-strong px-4 text-[14px] text-ink hover:border-[color:var(--brass)]"><IconExternal size={14} />{tx("Chart image · PNG 1200 × 630")}</a>
      </div>
      <details className="group mt-4 rounded-card border border-line">
        <summary className="flex min-h-11 cursor-pointer items-center px-4 text-[14px] text-ink-2 marker:text-ink-4"><Text value="Embed code and citation" /></summary>
        <div className="space-y-4 border-t border-line-soft p-4">
          <CodeBlock code={embed} title={tx("Embed the chart (HTML)")} wrap className="" />
          <CodeBlock code={citation} title={tx("Citation (APA)")} wrap className="" />
        </div>
      </details>
    </section>
  );
}

const LIMITS = [
  "Prices are per token, not per task: reasoning models spend far more tokens on the same job.",
  "Each model takes the score of its best configuration, which may also be the one that spends the most tokens.",
  "Retired models stay in: the line answers what could be bought at the time.",
  "Only first-party list prices count; open models served by third parties (Llama, for example) are left out.",
  "GPQA Diamond is saturating above 90%, where it separates frontier models less well; switch to the FrontierMath v2 tab above to track harder research-level reasoning.",
];

function Method({ data }: { data: CostOfIntelligence }) {
  const tx = useTranslate();
  const fmReady = hasFrontierMath(data);
  return (
    <div className="flex min-w-0 flex-col gap-7">
      <section>
        <h2 className="text-[16px] font-semibold text-ink"><Text value="How it is computed" /></h2>
        <div className="mt-2 space-y-2 text-[14px] leading-relaxed text-ink-3">
          <p><Text value="Capability is GPQA Diamond accuracy as measured by Epoch AI, taking each model's best configuration. Price is the first-party API list price per million tokens: standard tier, cache-miss input, shortest context, no launch promotions or batch discounts. Input and output are blended 3:1." /></p>
          <p><Text value="On every date a model launched or a price changed, each line takes the cheapest model at or above its threshold. The halving time is a least-squares fit of log price against months, with the line read on the first of every month." /></p>
        </div>
        <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-ink-4">
          <span>{tx("{0} models with a GPQA score and a first-party price", data.modelCount)}</span>
          {fmReady && data.frontierMath && <span>{tx("{0} models with a FrontierMath v2 score and a first-party price", data.frontierMath.modelCount)}</span>}
          {data.pricesVerifiedOn && <span className="num">{tx("Official prices checked {0}", data.pricesVerifiedOn)}</span>}
          {data.fx && <span className="num">{tx("CNY prices at {0} per USD ({1})", data.fx.rate.toFixed(4), data.fx.asOf)}</span>}
        </p>
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
          <Link to="/pricing" className="inline-flex min-h-11 items-center text-[color:var(--brass-hi)] hover:underline lg:min-h-0"><Text value="Compare live API pricing →" /></Link>
          <Link to="/leaderboard/sources/epoch-gpqa" className="inline-flex min-h-11 items-center text-ink-3 hover:text-[color:var(--brass-hi)] hover:underline lg:min-h-0"><Text value="GPQA Diamond source" /></Link>
          {fmReady && <Link to="/leaderboard/sources/epoch-frontiermath" className="inline-flex min-h-11 items-center text-ink-3 hover:text-[color:var(--brass-hi)] hover:underline lg:min-h-0"><Text value="FrontierMath v2 source" /></Link>}
        </div>
        {data.tiers.some((t) => t.points.some((p) => !p.verified)) && (
          <p className="mt-2 flex items-center gap-1.5 text-[13px] text-ink-4"><Swatch i={0} hollow /><Text value="Hollow dots are launch prices still awaiting a check against an archived vendor page." /></p>
        )}
      </section>
      <section>
        <h2 className="text-[16px] font-semibold text-ink"><Text value="What it does not say" /></h2>
        <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[14px] leading-relaxed text-ink-3">
          {LIMITS.map((line) => <li key={line}><Text value={line} /></li>)}
        </ul>
      </section>
    </div>
  );
}

/** The headline: how much cheaper the longest-running threshold has become, the figure set large. */
function Headline({ ratio }: { ratio: number }) {
  const tx = useTranslate();
  // The figure sits inside a translated sentence: split the sentence where it goes.
  const [before, after] = tx("{0}× cheaper.", "\u0000").split("\u0000") as [string, string];
  return <><Text value="The same intelligence," /><br />{before}<span className="text-[1.3em]">{ratioText(ratio)}</span>{after}</>;
}

export default function CostOfIntelligencePage() {
  const data = useLoaderData<typeof loader>() as CostOfIntelligence;
  const tx = useTranslate();
  const locale = useLocale();
  const url = `${siteUrl()}${localePath(PATH, locale)}`;
  const fmReady = hasFrontierMath(data);
  const [benchmark, setBenchmark] = useState<CoiBenchmarkId>("gpqa");
  const [selected, setSelected] = useState(0);

  const isFm = fmReady && benchmark === "frontiermath";
  const activeTiers = isFm ? data.frontierMath!.tiers : data.tiers;
  const benchShort = isFm ? "FrontierMath" : "GPQA";
  const benchFull = isFm ? "FrontierMath v2" : "GPQA Diamond";
  const activeCsv = isFm ? FM_CSV : CSV;
  const lead = leadTier(activeTiers);
  const first = lead?.points[0], now = lead?.points.at(-1);
  const faq = useMemo(() => buildFaq(tx, data), [tx, data]);

  const switchBenchmark = (next: CoiBenchmarkId) => {
    setBenchmark(next);
    setSelected(0);
  };

  return (
    <div className="pb-16">
      <Deck light="gold" label={tx("The cost of intelligence")}
        kicker={`${tx("The cost of intelligence")} · ${tx("Updated {0}", data.asOf)}`}
        title={lead?.ratio && first && now ? <Headline ratio={lead.ratio} /> : tx("The cost of intelligence")}
        description={<>
          {lead?.ratio && first && now && <p>{tx("In {0}, {1}-level capability cost {2} per million tokens. Today {3} does as well for {4}.", first.date.slice(0, 7), lead.reference, usd(first.price), now.model.name, usd(now.price))}</p>}
          <p className="mt-2 hidden text-[14px] lg:block"><Text value={isFm ? "Capability is FrontierMath v2 (Tiers 1–3) accuracy; price is the first-party API list price, input and output blended 3:1." : "Capability is GPQA Diamond accuracy; price is the first-party API list price, input and output blended 3:1."} /></p>
        </>}
      />
      {fmReady && data.frontierMath && (
        <div className="mt-5 lg:mt-6">
          <BenchmarkSwitcher benchmark={benchmark} gpqaCount={data.modelCount} fmCount={data.frontierMath.modelCount} onChange={switchBenchmark} />
        </div>
      )}

      <section className="mobile-card mt-5 lg:mt-6 lg:rounded-panel lg:border lg:border-line lg:bg-surface lg:px-7 lg:pb-5 lg:pt-6" aria-label={tx("Cheapest price per million tokens by {0} threshold, log scale", benchShort)}>
        <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between lg:gap-3">
          <TierPicker tiers={activeTiers} benchShort={benchShort} selected={selected} onSelect={setSelected} />
          {(() => {
            const [head, tail] = tx("Cheapest price per million tokens · log scale").split(" · ");
            return (
              <p className="mono min-w-0 text-[12px] leading-snug tracking-[0.04em] text-ink-4 sm:tracking-[0.08em]">
                {head}
                {tail && <>{" · "}<span className="whitespace-nowrap">{tail}</span></>}
              </p>
            );
          })()}
        </div>
        <div className="mt-6 grid gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,1fr)_200px]">
          <div className="min-w-0"><Chart key={benchmark} tiers={activeTiers} asOf={data.asOf} benchShort={benchShort} selected={selected} /></div>
          <Today tiers={activeTiers} benchShort={benchShort} selected={selected} onSelect={setSelected} />
        </div>
      </section>

      {fallsFastEverywhere(activeTiers) && (
        <p className="mt-7 rounded-card border border-[color:var(--brass)]/25 bg-[color:var(--brass)]/[.08] px-5 py-4 font-display text-[18px] leading-relaxed text-ink sm:text-[20px]">
          <Text value="The pattern: each new level of capability arrives at a high price and loses more than nine tenths of it within a year." />
        </p>
      )}

      <DollarBuys tiers={activeTiers} benchShort={benchShort} />
      <Steps tiers={activeTiers} asOf={data.asOf} benchShort={benchShort} csvHref={activeCsv} selected={selected} onSelect={setSelected} />

      <div className="mt-14">
        <SubscribeCta
          source="leaderboard_inline"
          title="当推理成本再降一个数量级，第一时间收到简报"
          body="追踪每次刷新价格曲线的新模型发布、API 调价与算力突破，每天一封附原始出处。免费，确认后开始发送，随时一键退订。"
          sample={{ to: "/daily" }}
          sticky
        />
      </div>

      <FaqSection items={faq} />

      <div className="mt-20 grid gap-10 lg:grid-cols-2">
        <CiteAndEmbed data={data} tiers={activeTiers} benchFull={benchFull} csvHref={activeCsv} url={url} />
        <Method data={data} />
      </div>
    </div>
  );
}
