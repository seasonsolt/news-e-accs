import { useEffect, useState } from "react";
import type { GroupInfo } from "@aihot/contracts/site";
import { contentHtmlLanguage } from "../../lib/content-language";
import { Link } from "../../lib/navigation";
import { Text, useLocale, useTranslate } from "../../lib/i18n";
import { outboundLink } from "../../lib/engagement";
import { reportsUrl, useReports } from "../feed/ReadingGroup";
import { IconArrowUpRight, IconChevronDown } from "../../components/icons";

const SHOWN = 5;

/** "谁在报道": the other reports of this item's news fact, listed on the page rather than behind a toggle. */
export function ItemSources({ group, parentId }: { group: GroupInfo; parentId: string }) {
  const tx = useTranslate();
  const locale = useLocale();
  const reports = useReports(reportsUrl(group.factId, undefined));
  const [all, setAll] = useState(false);
  useEffect(() => {
    void reports.load();
  }, [group.factId]);
  const others = (reports.reports ?? []).filter((r) => r.id !== parentId);
  const shown = all ? others : others.slice(0, SHOWN);
  const heading = group.additionalSourceCount > 0 ? tx("{0} 家信源报道", group.additionalSourceCount + 1) : tx("{0} 篇报道", group.reportCount);
  return (
    <section className="mt-10 border-t border-line pt-6">
      <h2 className="text-[12px] font-semibold tracking-[0.08em] uppercase text-ink-3">{heading}</h2>
      <ul className="mt-2.5 divide-y divide-line-soft">
        {shown.map((r) => {
          const lang = contentHtmlLanguage(r, locale) ?? "und";
          return (
            <li key={r.id} className="group flex items-start gap-3 py-3 transition-colors lg:-mx-2.5 lg:rounded-tile lg:px-2.5 lg:hover:bg-bg-sunk/60">
              <span className="w-[116px] shrink-0 truncate pt-0.5 text-[12.5px] font-medium text-ink-4 sm:w-[148px]">{r.source.name}</span>
              <div lang={lang} className="min-w-0 flex-1">
                <Link viewTransition to={`/items/${r.id}`} className="block text-[14px] font-medium leading-[1.55] text-ink-2 transition-colors hover:text-accent">
                  {r.title}
                </Link>
                {r.summary && (
                  <p className="mt-1 line-clamp-2 text-[13px] leading-[1.65] text-ink-3 [text-wrap:pretty]">{r.summary}</p>
                )}
              </div>
              <a href={r.originalUrl} target="_blank" rel="noopener noreferrer" {...outboundLink(r.originalUrl)} aria-label={tx("打开原文")} className="-my-1 grid size-8 shrink-0 place-items-center rounded-full text-ink-4 transition-[color,background-color,transform] duration-150 hover:bg-bg-muted/70 hover:text-accent active:scale-95">
                <IconArrowUpRight size={14} />
              </a>
            </li>
          );
        })}
        {reports.loading && others.length === 0 && [0, 1].map((i) => <li key={i} className="py-3"><div className="skeleton h-4" /></li>)}
      </ul>
      {reports.error && <button type="button" onClick={() => reports.load()} className="mt-2 text-[12.5px] font-medium text-hot hover:underline"><Text value="暂时无法加载，点此重试" /></button>}
      {!all && others.length > SHOWN && (
        <button type="button" onClick={() => setAll(true)} className="mt-2 inline-flex items-center gap-1 rounded-mark px-1 -ml-1 py-0.5 text-[12.5px] font-medium text-ink-3 transition-colors hover:text-accent">
          {tx("展开其余 {0} 篇", others.length - SHOWN)}
          <IconChevronDown size={13} />
        </button>
      )}
    </section>
  );
}
