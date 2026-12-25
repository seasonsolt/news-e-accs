// An event's numbers on a story page: one figure at a time, as large as it can be read, beside the bars it is
// measured on; then the smaller ones in a row; after the text the second comparison the same way, the others as bars, and the table.
import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import type { StoryBenchmark, StoryBrief } from "@aihot/contracts/site";
import { Text, useTranslate } from "../../lib/i18n";
import { measureOf } from "../../lib/measure";
import { useMotionAllowed } from "../motion/preferences";
import { benchmarkScaleMax, formatScore, RichInline } from "./StoryBrief";

const shown = (entry: StoryBenchmark["entries"][number], unit?: string | null) => entry.display?.trim() || formatScore(entry.value, unit);

/** The bars grow from nothing when they are scrolled to; without scripts or with motion off they simply stand. */
function Beams({ bench }: { bench: StoryBenchmark }) {
  const ref = useRef<HTMLDivElement>(null);
  const moving = useMotionAllowed();
  useEffect(() => {
    const beams = ref.current!;
    if (!moving || beams.getBoundingClientRect().top < window.innerHeight) return;
    beams.dataset.waiting = "";
    const seen = new IntersectionObserver(([entry]) => {
      if (!entry!.isIntersecting) return;
      delete beams.dataset.waiting;
      seen.disconnect();
    }, { threshold: 0.3 });
    seen.observe(beams);
    return () => { seen.disconnect(); delete beams.dataset.waiting; };
  }, [moving]);
  const max = benchmarkScaleMax(bench);
  const entries = [...bench.entries].sort((a, b) => (bench.lowerIsBetter ? a.value - b.value : b.value - a.value));
  return (
    <div ref={ref} className="item-beams">
      <h3>{bench.name}{bench.lowerIsBetter && <span> · <Text value="数值越低越好" /></span>}</h3>
      <ul>
        {entries.map((entry, i) => (
          <li key={`${entry.model}-${i}`} data-hot={entry.highlight || undefined} style={{ "--v": Math.min(1, Math.max(0, entry.value) / max).toFixed(3) } as CSSProperties}>
            <span>{entry.model}</span><span>{shown(entry, bench.unit)}</span><i aria-hidden="true" />
          </li>
        ))}
      </ul>
      {bench.note && <p><RichInline text={bench.note} /></p>}
    </div>
  );
}

function Figure({ value, label, detail, beside }: { value: string; label: string; detail?: string | null; beside?: ReactNode }) {
  return (
    <div className="item-number-wrap">
      <div className="mobile-card">
        <div className="item-number">
          <p className="item-figure">
            <span style={{ "--n": Math.max(1.8, measureOf(value)).toFixed(1) } as CSSProperties}>{value}</span>
            <b>{label}</b>
            {detail && <span>{detail}</span>}
          </p>
          {beside}
        </div>
      </div>
    </div>
  );
}

/** The metrics with the first comparison beside the first of them. */
export function ItemNumbers({ brief, lang }: { brief: StoryBrief; lang: string }) {
  const tx = useTranslate();
  const [main, ...metrics] = brief.metrics ?? [];
  const [bench, second] = brief.benchmarks ?? [];
  if (!main && !bench) return null;
  // The second comparison's own figure below already says this one.
  const top = second?.entries.find((e) => e.highlight);
  const rest = metrics.filter((m) => !top || m.value !== shown(top, second!.unit));
  return (
    <section lang={lang} aria-label={tx("关键数据")} data-story-brief>
      {main ? <Figure {...main} beside={bench && <Beams bench={bench} />} /> : <Compared bench={bench!} />}
      {rest.length > 0 && (
        <div className="item-rest-wrap">
          <div className="mobile-card-tight">
            <dl className="item-rest">
              {rest.map((m, i) => <div key={i}><dt>{m.label}</dt><dd>{m.value}</dd>{m.detail && <dd>{m.detail}</dd>}</div>)}
            </dl>
          </div>
        </div>
      )}
    </section>
  );
}

function Compared({ bench }: { bench: StoryBenchmark }) {
  const best = [...bench.entries].sort((a, b) => (bench.lowerIsBetter ? a.value - b.value : b.value - a.value))[0]!;
  const top = bench.entries.find((e) => e.highlight) ?? best;
  return <Figure value={shown(top, bench.unit)} label={top.model} beside={<Beams bench={bench} />} />;
}

/** What the text does not need first: the other comparisons and the table. */
export function ItemComparisons({ brief, lang }: { brief: StoryBrief; lang: string }) {
  const tx = useTranslate();
  const [second, ...others] = (brief.benchmarks ?? []).slice(1), table = brief.table;
  return (
    <>
      {second && (
        <section lang={lang} aria-label={tx("Benchmark 对比")}>
          <Compared bench={second} />
          {others.length > 0 && (
            <div className="item-others-wrap">
              <div className="mobile-card">
                <div className="item-others">{others.map((bench, i) => <Beams key={i} bench={bench} />)}</div>
              </div>
            </div>
          )}
        </section>
      )}
      {table && (
        <section lang={lang} className="item-wide">
          <h2>{table.title}</h2>
          <div className="mobile-card-tight">
            <table className="item-table">
              <thead><tr>{table.columns.map((column, i) => <th key={i} scope="col">{column}</th>)}</tr></thead>
              <tbody>
                {table.rows.map((row, r) => (
                  <tr key={r}>{row.map((cell, c) => c === 0 ? <th key={c} scope="row"><RichInline text={cell} /></th> : <td key={c} data-column={table.columns[c]}><RichInline text={cell} /></td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
