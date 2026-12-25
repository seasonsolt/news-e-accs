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
    {items.length > 0 && <Timeline items={items} story={story} current={current} />}
  </div>;
}

type Row = { key: string; id: string; title: string; source: string | null; at: string; here: boolean };

function Timeline({ items, story, current }: { items: StoryFollowup[]; story: StoryRef; current: CurrentReport }) {
  const tx = useTranslate();
  const rows: Row[] = items.map((d) => ({ key: d.factId, id: d.representative.id, title: d.representative.title, source: d.representative.source.name, at: d.representative.timelineAt, here: false }));
  rows.push({ key: `here:${current.id}`, id: current.id, title: current.title, source: null, at: current.timelineAt, here: true });
  rows.sort((a, b) => b.at.localeCompare(a.at));
  return (
    <section className="item-story">
      <div className="flex items-center justify-between gap-3">
        <h2><Text value="这件事的进展" /></h2>
        <MoreLink to={`/story/${story.publicId}`}><Text value="查看完整事件" /></MoreLink>
      </div>
      <ol className="relative mt-4 space-y-3.5 pl-5 before:absolute before:bottom-2.5 before:left-[4px] before:top-2 before:w-px before:bg-line-strong">
        {rows.map((r) => (
          <li key={r.key} className="relative">
            <span
              aria-hidden="true"
              className={`absolute -left-5 top-[7px] size-[9px] rounded-full ring-4 ring-bg ${r.here ? "bg-accent shadow-[0_0_0_2px_var(--accent-soft)]" : "border-[1.5px] border-line-strong bg-bg"}`}
            />
            <div className="text-[14px] tabular-nums text-ink-4" suppressHydrationWarning>{tx(monthDayTime(r.at))}</div>
            {r.here ? (
              <p className="mt-0.5 text-[16px] font-medium leading-[1.55] text-ink">
                {r.title}{" "}
                <span className="inline-flex align-[1px] items-center rounded-mark bg-accent-soft px-1.5 py-px text-[12px] font-semibold leading-[1.35] whitespace-nowrap text-accent">
                  <Text value="本条" />
                </span>
              </p>
            ) : (
              <Link viewTransition to={`/items/${r.id}`} className="group tap-row -mx-2 mt-0.5 block min-h-11 rounded-tile px-2 py-1.5 transition-colors lg:min-h-0 lg:py-0.5 lg:hover:bg-bg-sunk/55">
                <span className="text-[16px] leading-[1.55] text-ink-2 transition-colors group-hover:text-accent">{r.title}</span>
                <span className="ml-2 whitespace-nowrap text-[14px] text-ink-4">{r.source}</span>
              </Link>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
