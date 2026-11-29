import { Link } from "../../lib/navigation";
import { useTranslate, Text } from "../../lib/i18n";

import type { StoryFollowup, StoryFollowupsResponse, StoryRef } from "@aihot/contracts/site";
import { MoreLink } from "../../components/ui/Page";
import { monthDayTime } from "../../lib/format";

/** The report this page shows, placed among the event's developments. */
export interface CurrentReport { id: string; title: string; timelineAt: string }

/**
 * "这件事的进展": the event's developments as a dated line, newest first, with this page's own report
 * marked where it falls and a link to the whole event, included in the first HTML.
 */
export function StoryFollowups({ followups, story, current }: { followups: StoryFollowupsResponse | null; story: StoryRef; current: CurrentReport }) {
  const items = Array.isArray(followups?.items) ? followups.items.filter((d) => d.representative.id !== current.id) : [];
  return <div>
    <noscript><Link to={`/story/${story.publicId}`}><Text value="查看事件全部后续" /></Link></noscript>
    {items.length > 0 && <Timeline items={items} more={!!followups?.more} story={story} current={current} />}
  </div>;
}

type Row = { key: string; id: string; title: string; source: string | null; at: string; here: boolean };

function Timeline({ items, more, story, current }: { items: StoryFollowup[]; more: boolean; story: StoryRef; current: CurrentReport }) {
  const tx = useTranslate();
  const rows: Row[] = items.map((d) => ({ key: d.factId, id: d.representative.id, title: d.representative.title, source: d.representative.source.name, at: d.representative.timelineAt, here: false }));
  rows.push({ key: `here:${current.id}`, id: current.id, title: current.title, source: null, at: current.timelineAt, here: true });
  rows.sort((a, b) => b.at.localeCompare(a.at));
  return (
    <section className="mt-10 border-t border-line pt-6">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[12px] font-semibold tracking-[0.08em] uppercase text-ink-3"><Text value="这件事的进展" /><span className="num font-normal tracking-normal text-ink-4"> · {rows.length}{more ? "+" : ""}</span></h2>
        <MoreLink to={`/story/${story.publicId}`}><Text value="查看完整事件" /></MoreLink>
      </div>
      <ol className="relative mt-4 space-y-3.5 pl-5 before:absolute before:bottom-2.5 before:left-[4px] before:top-2 before:w-px before:bg-line-strong">
        {rows.map((r) => (
          <li key={r.key} className="relative">
            <span
              aria-hidden="true"
              className={`absolute -left-5 top-[6px] size-[9px] rounded-full ring-4 ring-bg ${r.here ? "bg-accent shadow-[0_0_0_2px_var(--accent-soft)]" : "border-[1.5px] border-line-strong bg-bg"}`}
            />
            <div className="mono text-[11.5px] text-ink-4" suppressHydrationWarning>{tx(monthDayTime(r.at))}</div>
            {r.here ? (
              <p className="mt-0.5 text-[14px] font-medium leading-[1.55] text-ink">
                {r.title}{" "}
                <span className="inline-flex align-[1px] items-center rounded-mark bg-accent-soft px-1.5 py-px text-[11px] font-semibold leading-[1.35] whitespace-nowrap text-accent">
                  <Text value="本条" />
                </span>
              </p>
            ) : (
              <Link viewTransition to={`/items/${r.id}`} className="group mt-0.5 block rounded-tile transition-colors lg:-mx-2 lg:px-2 lg:py-0.5 lg:hover:bg-bg-sunk/55">
                <span className="text-[14px] leading-[1.55] text-ink-2 transition-colors group-hover:text-accent">{r.title}</span>
                <span className="ml-2 whitespace-nowrap text-[12px] text-ink-4">{r.source}</span>
              </Link>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
