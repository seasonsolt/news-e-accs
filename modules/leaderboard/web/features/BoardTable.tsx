import { Link } from "@aihot/web/lib/navigation";
import { Text, useTranslate } from "@aihot/web/lib/i18n";
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { LbBoardEntry } from "@aihot/leaderboard/contracts";
import { LB_CONFIDENCE_LABELS } from "@aihot/leaderboard/contracts";
import { BrandMark } from "@aihot/web/components/BrandMark";
import { EvidenceBadge } from "./Evidence";
import { modelHref, yuan } from "./format";
import { useAt, withAt } from "@aihot/web/features/chrono/at";
import { useMotionAllowed } from "@aihot/web/features/motion/preferences";
import { CountUp } from "@aihot/web/features/motion/react-bits/CountUp";
import { SplitFlapText } from "@aihot/web/features/motion/react-bits/SplitFlapText";

type SortKey = "rank" | "released" | "coverage" | "cached" | "input" | "output";

function sortValue(e: LbBoardEntry, key: SortKey): number | null {
  switch (key) {
    case "rank":
      return e.rank;
    case "released":
      return e.model.releasedAt ? -Date.parse(e.model.releasedAt) : null;
    case "coverage":
      return -(e.coverage * 1000 + e.sourceCount);
    case "cached":
      return e.price?.cachedCny ?? null;
    case "input":
      return e.price?.inputCny ?? null;
    case "output":
      return e.price?.outputCny ?? null;
  }
}

function sorted(entries: LbBoardEntry[], key: SortKey, dir: 1 | -1) {
  return [...entries].sort((a, b) => {
    const va = sortValue(a, key);
    const vb = sortValue(b, key);
    if (va === null && vb === null) return a.rank - b.rank;
    if (va === null) return 1; // unknown prices and dates always sink
    if (vb === null) return -1;
    return (va - vb) * dir || a.rank - b.rank;
  });
}

/** The top three sit on a small tinted plate; the rest are plain numbers. */
function Rank({ rank, viewSwitch, delay }: { rank: number; viewSwitch: boolean; delay: number }) {
  const n = <SplitFlapText text={String(rank).padStart(2, "0")} viewSwitch={viewSwitch} delay={delay} />;
  if (rank <= 3) {
    return <span className="mono inline-flex h-7 w-[26px] items-center justify-center rounded-full bg-accent/[0.06] text-[13px] font-bold text-accent">{n}</span>;
  }
  return <span className="mono text-[13px] text-ink-4">{n}</span>;
}

function SortHeader({ k, children, sort, dir, onSort, align = "left", className = "" }: { k: SortKey; children: ReactNode; sort: SortKey; dir: 1 | -1; onSort: (k: SortKey) => void; align?: "left" | "right"; className?: string }) {
  const active = sort === k;
  return (
    <th scope="col" aria-sort={active ? (dir === 1 ? "ascending" : "descending") : "none"} className={`px-3 py-2.5 font-medium ${align === "right" ? "text-right" : "text-left"} ${className}`}>
      <button type="button" onClick={() => onSort(k)} className={`group/sort inline-flex items-start gap-1 text-left transition-colors hover:text-ink ${active ? "text-accent" : ""}`}>
        <span>{children}</span>
        <span className={`mt-[3px] text-[12px] transition ${active ? "opacity-100" : "opacity-0 group-hover/sort:opacity-40"} ${active && dir === -1 ? "rotate-180" : ""}`} aria-hidden="true">
          ▲
        </span>
      </button>
    </th>
  );
}

const MOBILE_SORTS: Array<{ key: SortKey; label: string }> = [
  { key: "rank", label: "排名" },
  { key: "released", label: "上线日期" },
  { key: "coverage", label: "评测证据" },
  { key: "input", label: "输入价格" },
  { key: "output", label: "输出价格" },
  { key: "cached", label: "缓存价格" },
];

const unit = <span className="block text-[12px] font-normal text-ink-4"><Text value="人民币 / 百万 Token" /></span>;

// Scores stay final at paint; switched boards and initially below-fold rows get one bounded reveal.
export function BoardTable({ entries, board, viewSwitch = false }: { entries: LbBoardEntry[]; board: string; viewSwitch?: boolean }) {
  const tx = useTranslate();
  const at = useAt();
  const motionAllowed = useMotionAllowed();
  const [sort, setSort] = useState<SortKey>("rank");
  const [dir, setDir] = useState<1 | -1>(1);
  const rows = useMemo(() => sorted(entries, sort, dir), [entries, sort, dir]);
  // Re-sorting moves each row from where it was to its new place (FLIP), as rows keep their key.
  const body = useRef<HTMLTableSectionElement>(null);
  const tops = useRef(new Map<string, number>());
  const order = rows.map((e) => e.model.slug).join(",");
  useLayoutEffect(() => {
    if (!body.current) return;
    const animations: Animation[] = [];
    const next = new Map<string, number>();
    for (const row of Array.from(body.current.rows)) {
      const key = row.dataset.slug ?? "";
      const prev = tops.current.get(key);
      next.set(key, row.offsetTop);
      if (prev !== undefined && prev !== row.offsetTop && motionAllowed && row.animate) {
        animations.push(row.animate([{ transform: `translateY(${prev - row.offsetTop}px)` }, { transform: "none" }], { duration: 420, easing: "cubic-bezier(0.25, 1, 0.5, 1)" }));
      }
    }
    tops.current = next;
    return () => { for (const animation of animations) animation.cancel(); };
  }, [order, motionAllowed]);
  const onSort = (k: SortKey) => {
    if (k === sort) setDir((d) => (d === 1 ? -1 : 1));
    else {
      setSort(k);
      setDir(1);
    }
  };
  // No official price yet reads "待核验"; a price without that tier (no cache pricing) reads "—".
  const price = (e: LbBoardEntry, v: number | null | undefined) =>
    !e.price ? <span className="text-[12px] text-ink-4"><Text value="待核验" /></span> : v == null ? <span className="text-ink-4">—</span> : yuan(v);

  return (
    <>
    <div role="group" aria-label={tx("排序")} className="h-scroll-bleed scroll-fade-x scrollbar-none flex items-center gap-1.5 overflow-x-auto overscroll-x-contain border-t border-line py-2 lg:hidden">
      {MOBILE_SORTS.map((s) => {
        const active = sort === s.key;
        return (
          <button
            key={s.key}
            type="button"
            aria-pressed={active}
            onClick={() => onSort(s.key)}
            className={`tap-scale inline-flex h-11 shrink-0 items-center gap-1 rounded-full border px-3.5 text-[13px] font-medium transition-colors ${active ? "border-accent/45 bg-accent-soft text-accent" : "border-line bg-surface text-ink-3"}`}
          >
            <span>{tx(s.label)}</span>
            {active && <span className={`text-[12px] transition-transform ${dir === -1 ? "rotate-180" : ""}`} aria-hidden="true">▲</span>}
          </button>
        );
      })}
    </div>
    <table className="w-full table-fixed border-collapse text-[14px] lg:table-auto">
      <caption className="sr-only"><Text value="可按列重排的前" />{entries.length}<Text value="名模型" /></caption>
      <thead className="bg-[rgba(28,39,51,0.04)] text-[12px] text-ink-4 dark:bg-white/[0.03]">
        <tr className="border-y border-line">
          <th scope="col" className="w-[48px] py-1 pl-3 pr-1 text-left font-medium lg:w-[68px] lg:py-2.5 lg:pl-[22px] lg:pr-3">
            <button type="button" onClick={() => onSort("rank")} className={`inline-flex min-h-11 min-w-11 items-center transition-colors hover:text-ink lg:min-h-0 lg:min-w-0 ${sort === "rank" ? "text-accent" : ""}`}><Text value="排名" /></button>
          </th>
          <th scope="col" className="px-2 py-1 text-left font-medium lg:px-3 lg:py-2.5"><Text value="模型" /></th>
          <SortHeader k="released" sort={sort} dir={dir} onSort={onSort} className="hidden lg:table-cell"><Text value="上线日期" /></SortHeader>
          <SortHeader k="coverage" sort={sort} dir={dir} onSort={onSort} className="hidden lg:table-cell"><Text value="评测证据" /></SortHeader>
          <SortHeader k="cached" sort={sort} dir={dir} onSort={onSort} className="hidden lg:table-cell"><Text value="缓存价格" />{unit}</SortHeader>
          <SortHeader k="input" sort={sort} dir={dir} onSort={onSort} className="hidden lg:table-cell"><Text value="输入价格" />{unit}</SortHeader>
          <SortHeader k="output" sort={sort} dir={dir} onSort={onSort} className="hidden lg:table-cell"><Text value="输出价格" />{unit}</SortHeader>
          <th scope="col" className="w-[100px] py-1 pl-1 pr-3 text-right font-medium lg:w-auto lg:py-2.5 lg:pl-3 lg:pr-[22px]">
            <button
              type="button"
              onClick={() => onSort("rank")}
              title={tx("共识指数把支持原排名的证据差异换算为 0—100，不是正确率。")}
              className={`inline-flex min-h-11 items-center justify-end gap-1 text-right leading-tight transition-colors hover:text-ink lg:min-h-0 lg:whitespace-nowrap ${sort === "rank" ? "text-accent" : ""}`}
            ><span><Text value="共识指数" /></span><span className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-full border border-current text-[12px] leading-none">i</span>
            </button>
          </th>
        </tr>
      </thead>
      <tbody ref={body}>
        {rows.map((e, i) => (
          <tr key={e.model.slug} data-slug={e.model.slug} className="group tap-row relative border-b border-line last:border-b-0 transition-colors hover:bg-accent-softer">
            <td className="py-3 pl-3 pr-1 align-top lg:py-3 lg:pl-[22px] lg:pr-3 lg:align-middle">
              <Rank rank={e.rank} viewSwitch={viewSwitch && i < 12} delay={Math.min(i, 10) * 18} />
            </td>
            <td className="min-w-0 px-2 py-3 lg:px-3">
              <Link to={withAt(modelHref(e.model.slug, board), at)} prefetch="intent" className="block after:absolute after:inset-0 after:content-['']">
                <span className="flex min-w-0 items-center gap-2.5 lg:gap-3">
                  <BrandMark brand={e.model.brand} size={30} className="shrink-0" />
                  <span className="min-w-0 flex-1">
                    <strong className="block truncate text-[16px] font-[650] leading-[21px] text-ink transition-colors group-hover:text-accent">{e.model.name}</strong>
                    <small className="block truncate text-[12px] leading-[18px] text-ink-4">
                      {e.model.provider ?? "—"}
                      {e.model.releasedAt && <span className="num lg:hidden"> · {e.model.releasedAt.slice(0, 7)}</span>}
                    </small>
                  </span>
                </span>
                {/* Phones: compact 2-line scannable metadata + price under the name block. */}
                <span className="mt-1.5 block space-y-0.5 text-[12px] leading-[1.55] text-ink-3 lg:hidden">
                  <span className="block truncate text-ink-4">
                    <span className="num">{e.sourceCount}</span><Text value="项评测" /> · {tx(LB_CONFIDENCE_LABELS[e.confidence])}
                  </span>
                  {e.price ? (
                    <span className="num block truncate text-ink-2">
                      <Text value="输入" /> {yuan(e.price.inputCny)} <Text value="· 输出" /> {yuan(e.price.outputCny)}
                      {e.price.cachedCny != null && <span className="text-ink-4"> · <Text value="缓存" /> {yuan(e.price.cachedCny)}</span>}
                    </span>
                  ) : (
                    <span className="block text-ink-4"><Text value="待核验" /></span>
                  )}
                </span>
              </Link>
            </td>
            <td className="mono hidden px-3 py-3 text-[12px] text-ink-3 lg:table-cell">
              <time dateTime={e.model.releasedAt ?? undefined}>{e.model.releasedAt ?? "—"}</time>
            </td>
            <td className="relative z-10 hidden px-3 py-3 lg:table-cell">
              <span className="num block text-[13px] text-ink-2">{e.sourceCount}<Text value="项评测" /></span>
              <EvidenceBadge confidence={e.confidence} stability={e.stability} rank={e.rank} />
            </td>
            <td className="mono hidden px-3 py-3 text-[14px] font-medium text-ink lg:table-cell">{price(e, e.price?.cachedCny)}</td>
            <td className="mono hidden px-3 py-3 text-[14px] font-medium text-ink lg:table-cell">{price(e, e.price?.inputCny)}</td>
            <td className="mono hidden px-3 py-3 text-[14px] font-medium text-ink lg:table-cell">{price(e, e.price?.outputCny)}</td>
            <td className="py-3 pl-1 pr-3 text-right align-top lg:pl-3 lg:pr-[22px] lg:align-middle">
              <strong className={`mono inline-block text-[18px] font-semibold leading-7 tracking-[-0.02em] sm:text-[20px] ${e.rank <= 3 ? "text-accent" : "text-ink"}`} aria-label={tx("{0} 共识指数 {1}", e.model.name, e.score.toFixed(1))}>
                <CountUp value={e.score} viewSwitch={viewSwitch && i < 12} delay={Math.min(i, 10) * 18} />
              </strong>
              <span aria-hidden="true" className="ml-auto mt-1 hidden h-[3px] w-[68px] overflow-hidden rounded-full bg-line-soft lg:block">
                <span className={`block h-full origin-left ${e.rank <= 3 ? "bg-accent" : "bg-line-strong"}`} style={{ transform: `scaleX(${Math.min(1, Math.max(0, e.score / 100)).toFixed(3)})` }} />
              </span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
    </>
  );
}
