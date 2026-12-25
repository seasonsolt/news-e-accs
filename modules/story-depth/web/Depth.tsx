import type { PublishedDepth } from "../contracts.ts";

export default function Depth({ data }: { data: unknown }) {
  const depth = data as PublishedDepth;
  const d = depth.content;
  const source = (id: string) => <a className="inline-block py-1 text-accent underline underline-offset-2 lg:py-0" href={`/items/${encodeURIComponent(id)}`}>{depth.sources.find((s) => s.id === id)?.name ?? "Source report"}</a>;
  return <section lang="en" aria-labelledby="story-depth-title" className="space-y-5 border-t border-line pt-6 text-[16px] leading-[1.75] text-ink-2">
    <header><h2 id="story-depth-title" className="text-[20px] font-semibold text-ink">In depth</h2>
      <p className="mt-1 text-[12px] text-ink-4">AI drafted · Human reviewed · <time dateTime={depth.publishedAt}>{depth.publishedAt.slice(0, 10)}</time></p></header>
    <div><h3 className="text-[16px] font-semibold text-ink">Background</h3><p className="mt-2 whitespace-pre-line">{d.background}</p></div>
    <div><h3 className="text-[16px] font-semibold text-ink">Key numbers</h3>{d.numbers.length ? <ul className="mt-2 space-y-3">{d.numbers.map((n, i) => <li key={i}><strong className="text-ink">{n.value}</strong> — {n.context} <span className="text-[14px]">({source(n.reportId)})</span></li>)}</ul> : <p className="mt-2 text-ink-3">No figures established by the available reports.</p>}</div>
    <div><h3 className="text-[16px] font-semibold text-ink">Reactions</h3>{d.reactions.length ? <ul className="mt-2 space-y-3">{d.reactions.map((r, i) => <li key={i}><strong className="text-ink">{r.who}</strong>: {r.text} <span className="text-[14px]">({source(r.reportId)})</span></li>)}</ul> : <p className="mt-2 text-ink-3">No reactions established by the available reports.</p>}</div>
    <div><h3 className="text-[16px] font-semibold text-ink">What it accelerates</h3><p className="mt-2 whitespace-pre-line">{d.accelerates}</p></div>
    {d.curve && <div><h3 className="text-[16px] font-semibold text-ink">Which curve it pushes</h3><a className="mt-1 inline-flex min-h-11 items-center text-accent underline underline-offset-4 lg:mt-2 lg:min-h-0" href={d.curve.path}>{d.curve.label}</a></div>}
  </section>;
}
