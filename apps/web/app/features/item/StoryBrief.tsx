import { Fragment, type ReactNode } from "react";
import type { StoryBenchmark, StoryBrief } from "@aihot/contracts/site";
import { IconArrowUpRight } from "../../components/icons";
import { outboundLink } from "../../lib/engagement";
import { Text, useTranslate } from "../../lib/i18n";

const INLINE_TOKEN = /(`[^`\n]+`|https?:\/\/[^\s<>()[\]'"，。；：、！？）】》]+)/g;

function compactUrl(raw: string): string {
  try {
    const u = new URL(raw);
    const label = `${u.host.replace(/^www\./, "")}${u.pathname === "/" ? "" : u.pathname.replace(/\/$/, "")}`;
    return label.length > 56 ? `${label.slice(0, 53)}…` : label;
  } catch {
    return raw.length > 56 ? `${raw.slice(0, 53)}…` : raw;
  }
}

/** Renders plain editorial text with clickable https links and styled inline `code` pills (no raw HTML). */
export function RichInline({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE_TOKEN)) {
    const start = match.index ?? 0;
    if (start > last) parts.push(text.slice(last, start));
    const token = match[0]!;
    if (token.startsWith("`") && token.endsWith("`") && token.length > 2) {
      parts.push(
        <code key={start} className="rounded-mark bg-bg-sunk px-1.5 py-0.5 font-mono text-[0.86em] text-ink">
          {token.slice(1, -1)}
        </code>,
      );
      last = start + token.length;
    } else {
      const cleaned = token.replace(/[.,;:!?)]+$/, "");
      const trailing = token.slice(cleaned.length);
      if (/^https?:\/\//i.test(cleaned)) {
        parts.push(
          <a
            key={start}
            href={cleaned}
            target="_blank"
            rel="noopener noreferrer"
            {...outboundLink(cleaned)}
            className="inline-flex items-baseline gap-0.5 break-all text-accent underline decoration-accent/35 underline-offset-[3px] transition-colors hover:decoration-accent"
          >
            <span>{compactUrl(cleaned)}</span>
            <IconArrowUpRight size={11.5} className="shrink-0 translate-y-[1px]" />
          </a>,
        );
        if (trailing) parts.push(trailing);
      } else {
        parts.push(token);
      }
      last = start + token.length;
    }
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts.map((node, index) => <Fragment key={index}>{node}</Fragment>)}</>;
}

export function formatScore(value: number, unit?: string | null): string {
  const n = Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));
  if (!unit) return n;
  return unit === "%" || unit === "×" ? `${n}${unit}` : `${n} ${unit}`;
}

export function benchmarkScaleMax(bench: StoryBenchmark): number {
  const maxVal = Math.max(...bench.entries.map((e) => Math.max(0, e.value)), 0);
  if (bench.scaleMax && bench.scaleMax >= maxVal) return bench.scaleMax;
  if (bench.unit === "%" && maxVal <= 100) return 100;
  return maxVal > 0 ? maxVal * 1.08 : 1;
}

function BenchmarkCard({ bench }: { bench: StoryBenchmark }) {
  const denom = benchmarkScaleMax(bench);
  const sorted = [...bench.entries].sort((a, b) => (bench.lowerIsBetter ? a.value - b.value : b.value - a.value));
  const best = sorted[0]?.value;
  return (
    <div className="rounded-card border border-line-soft bg-surface p-4 shadow-[var(--shadow-card)] lg:p-5">
      <div className="flex items-start justify-between gap-2.5">
        <h3 className="text-[14px] font-semibold leading-snug text-ink">{bench.name}</h3>
        {bench.lowerIsBetter ? (
          <span className="shrink-0 rounded-full bg-bg-sunk px-2 py-0.5 text-[12px] font-medium text-ink-3">
            <Text value="数值越低越好" />
          </span>
        ) : bench.unit ? (
          <span className="mono shrink-0 text-[12px] text-ink-4">{bench.unit}</span>
        ) : null}
      </div>
      <div className="mt-3.5 space-y-2.5">
        {sorted.map((entry, idx) => {
          const width = Math.max(4, Math.min(100, (Math.max(0, entry.value) / denom) * 100));
          const isBest = best !== undefined && entry.value === best;
          const label = entry.display?.trim() || formatScore(entry.value, bench.unit);
          return (
            <div key={`${entry.model}-${idx}`}>
              <div className="flex items-baseline justify-between gap-2 text-[13px] leading-snug">
                <span className={`flex min-w-0 items-center gap-1.5 truncate ${entry.highlight ? "font-semibold text-ink" : "text-ink-2"}`}>
                  {entry.highlight && <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />}
                  <span className="truncate">{entry.model}</span>
                </span>
                <span className={`mono num shrink-0 text-[13px] ${entry.highlight ? "font-bold text-accent" : isBest ? "font-semibold text-ink" : "font-medium text-ink-3"}`}>
                  {label}
                </span>
              </div>
              <div className="mt-1 h-[7px] w-full overflow-hidden rounded-full bg-bg-sunk">
                <div
                  className={`h-full rounded-full ${entry.highlight ? "bg-accent" : isBest ? "bg-ink-3/55" : "bg-ink-4/30"}`}
                  style={{ width: `${width.toFixed(1)}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
      {bench.note && (
        <p className="mt-3 border-t border-line-soft pt-2.5 text-[12px] leading-[1.55] text-ink-4">
          <RichInline text={bench.note} />
        </p>
      )}
    </div>
  );
}

/** Shared comparison matrix across 2+ benchmarks when models overlap across tests. */
function BenchmarkMatrix({ benchmarks }: { benchmarks: StoryBenchmark[] }) {
  if (benchmarks.length < 2) return null;
  const stats = new Map<string, { model: string; highlight: boolean; count: number; scores: Map<number, { value: number; display: string }> }>();
  for (const [bIdx, bench] of benchmarks.entries()) {
    for (const entry of bench.entries) {
      const key = entry.model.toLowerCase();
      const existing = stats.get(key) ?? { model: entry.model, highlight: false, count: 0, scores: new Map() };
      if (entry.highlight) existing.highlight = true;
      if (!existing.scores.has(bIdx)) {
        existing.count += 1;
        existing.scores.set(bIdx, { value: entry.value, display: entry.display?.trim() || formatScore(entry.value, bench.unit) });
      }
      stats.set(key, existing);
    }
  }
  const rows = [...stats.values()].sort((a, b) => Number(b.highlight) - Number(a.highlight) || b.count - a.count || a.model.localeCompare(b.model));
  const sharedModels = rows.filter((r) => r.count >= 2).length;
  if (sharedModels < 2) return null;
  const bestByCol = benchmarks.map((b) =>
    b.lowerIsBetter ? Math.min(...b.entries.map((e) => e.value)) : Math.max(...b.entries.map((e) => e.value)),
  );
  return (
    <div className="table-scroll mt-4 overflow-x-auto overscroll-x-contain rounded-card border border-line-soft bg-surface">
      <table className="w-full border-collapse text-left text-[13px]">
        <thead>
          <tr className="border-b border-line-soft bg-bg-sunk/55 text-[12px] font-semibold text-ink-3">
            <th scope="col" className="px-2.5 py-2.5 lg:px-3.5"><Text value="模型 / 方案" /></th>
            {benchmarks.map((b, idx) => (
              <th key={idx} scope="col" className="whitespace-nowrap px-2.5 py-2.5 text-right lg:px-3.5">
                {b.name}
                {b.lowerIsBetter ? <span className="ml-1 font-normal text-ink-4">↓</span> : null}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line-soft">
          {rows.map((row) => (
            <tr key={row.model} className={row.highlight ? "bg-accent-softer/35" : undefined}>
              <th scope="row" className={`whitespace-nowrap px-2.5 py-2.5 font-medium lg:px-3.5 ${row.highlight ? "text-ink font-semibold" : "text-ink-2"}`}>
                <span className="inline-flex items-center gap-1.5">
                  {row.highlight && <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />}
                  {row.model}
                </span>
              </th>
              {benchmarks.map((_, bIdx) => {
                const cell = row.scores.get(bIdx);
                const isBest = cell !== undefined && cell.value === bestByCol[bIdx];
                return (
                  <td
                    key={bIdx}
                    className={`mono num whitespace-nowrap px-2.5 py-2.5 text-right lg:px-3.5 ${
                      !cell ? "text-ink-4" : row.highlight ? "font-bold text-accent" : isBest ? "font-semibold text-ink" : "text-ink-2"
                    }`}
                  >
                    {cell ? cell.display : "—"}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Structured visual briefing: KPI metrics strip, benchmark comparison charts/matrix, and spec table. */
export function StoryBriefPanel({ brief, lang, className = "mt-8" }: { brief: StoryBrief; lang: string; className?: string }) {
  const tx = useTranslate();
  const metrics = brief.metrics ?? [];
  const benchmarks = brief.benchmarks ?? [];
  const table = brief.table ?? null;
  if (!metrics.length && !benchmarks.length && !table) return null;
  const metricGrid =
    metrics.length >= 4 ? "grid-cols-2 sm:grid-cols-4"
      : metrics.length === 3 ? "grid-cols-2 sm:grid-cols-3"
        : metrics.length === 2 ? "grid-cols-2"
          : "grid-cols-1";
  return (
    <div lang={lang} className={`space-y-7 ${className}`} data-story-brief>
      {metrics.length > 0 && (
        <section aria-label={tx("关键数据")}>
          <h2 className="text-[12px] font-semibold tracking-[0.1em] uppercase text-ink-3"><Text value="关键数据" /></h2>
          <dl className={`mt-2.5 grid gap-2.5 ${metricGrid}`}>
            {metrics.map((m, idx) => (
              <div key={idx} className="rounded-card border border-line-soft bg-bg-sunk/45 px-3.5 py-3">
                <dt className="text-[12px] font-medium text-ink-4">{m.label}</dt>
                <dd className="num mt-1 text-[18px] font-bold leading-snug tracking-[-0.015em] text-ink lg:text-[18px]">{m.value}</dd>
                {m.detail && <p className="mt-1 text-[12px] leading-[1.45] text-ink-3">{m.detail}</p>}
              </div>
            ))}
          </dl>
        </section>
      )}

      {benchmarks.length > 0 && (
        <section aria-label={tx("Benchmark 对比")}>
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-[12px] font-semibold tracking-[0.1em] uppercase text-ink-3"><Text value="Benchmark 对比" /></h2>
          </div>
          <div className={`mt-2.5 grid gap-3 ${benchmarks.length > 1 ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1"}`}>
            {benchmarks.map((bench, idx) => (
              <BenchmarkCard key={`${bench.name}-${idx}`} bench={bench} />
            ))}
          </div>
          <BenchmarkMatrix benchmarks={benchmarks} />
        </section>
      )}

      {table && (
        <section aria-label={table.title}>
          <h2 className="text-[12px] font-semibold tracking-[0.1em] uppercase text-ink-3">{table.title}</h2>
          <div className="table-scroll mt-2.5 overflow-x-auto overscroll-x-contain rounded-card border border-line-soft bg-surface">
            <table className="w-full border-collapse text-left text-[14px] leading-[1.6]">
              <thead>
                <tr className="border-b border-line-soft bg-bg-sunk/55 text-[12px] font-semibold text-ink-3">
                  {table.columns.map((col, idx) => (
                    <th key={idx} scope="col" className="whitespace-nowrap px-2.5 py-2.5 lg:px-3.5">{col}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line-soft">
                {table.rows.map((row, rIdx) => (
                  <tr key={rIdx}>
                    {row.map((cell, cIdx) =>
                      cIdx === 0 ? (
                        <th key={cIdx} scope="row" className="whitespace-nowrap px-2.5 py-2.5 align-top font-medium text-ink lg:px-3.5">
                          <RichInline text={cell} />
                        </th>
                      ) : (
                        <td key={cIdx} className="px-2.5 py-2.5 align-top text-ink-2 lg:px-3.5">
                          <RichInline text={cell} />
                        </td>
                      ),
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
