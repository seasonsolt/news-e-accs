import { useEffect, useState, type CSSProperties } from "react";
import type { GroupInfo } from "@aihot/contracts/site";
import { contentHtmlLanguage } from "../../lib/content-language";
import { Link } from "../../lib/navigation";
import { Text, useLocale, useTranslate } from "../../lib/i18n";
import { outboundLink } from "../../lib/engagement";
import { monthDayTime } from "../../lib/format";
import { reportsUrl, useReports } from "../feed/ReadingGroup";
import { IconArrowUpRight, IconChevronDown } from "../../components/icons";
import { lightStrip } from "../sky/light.ts";

const SHOWN = 8;

/** Who reported this item's news fact: every report where it falls on a strip of those hours' light, then listed in that order. */
export function ItemSources({ group, currentId }: { group: GroupInfo; currentId: string }) {
  const tx = useTranslate();
  const locale = useLocale();
  const { reports: loaded, loading, error, load } = useReports(reportsUrl(group.factId, undefined));
  const [all, setAll] = useState(false);
  useEffect(() => {
    void load();
  }, [group.factId]);
  const reports = [...(loaded ?? [])].sort((a, b) => a.timelineAt.localeCompare(b.timelineAt));
  if (loaded && reports.length < 2) return null;
  const strip = reports.length ? lightStrip(reports.map((r) => r.timelineAt)) : null;
  return (
    <section className="item-wide">
      <h2>{tx("{0} 篇报道，落在这段天光里", loaded ? reports.length : group.reportCount)}</h2>
      <div className="item-light" aria-hidden="true" style={strip ? { "--hours": strip.gradient } as CSSProperties : undefined}>
        {strip?.places.map((place, i) => <i key={reports[i]!.id} data-here={reports[i]!.id === currentId || undefined} style={{ left: `${place.toFixed(2)}%` }} />)}
      </div>
      {strip && <p className="item-ends" aria-hidden="true"><span>{tx(monthDayTime(reports[0]!.timelineAt))}</span><span>{tx(monthDayTime(reports.at(-1)!.timelineAt))}</span></p>}
      <ol className="item-reports">
        {(all ? reports : reports.slice(0, SHOWN)).map((r) => (
          <li key={r.id} data-here={r.id === currentId || undefined}>
            <time dateTime={r.timelineAt}>{tx(monthDayTime(r.timelineAt))}</time>
            <b>{r.source.name}</b>
            <span lang={contentHtmlLanguage(r, locale) ?? "und"}>
              {r.id === currentId ? <>{r.title}（<Text value="本条" />）</> : <Link viewTransition to={`/items/${r.id}`}>{r.title}</Link>}
            </span>
            <a href={r.originalUrl} target="_blank" rel="noopener noreferrer" {...outboundLink(r.originalUrl)} aria-label={`${tx("打开原文")}：${r.source.name}`}><IconArrowUpRight size={16} /></a>
          </li>
        ))}
      </ol>
      {loading && !loaded && <div className="skeleton mt-6 h-16" />}
      {error && <button type="button" onClick={() => load()} className="item-more text-hot"><Text value="暂时无法加载，点此重试" /></button>}
      {!all && reports.length > SHOWN && <button type="button" onClick={() => setAll(true)} className="item-more">{tx("展开其余 {0} 篇", reports.length - SHOWN)} <IconChevronDown size={14} /></button>}
    </section>
  );
}
