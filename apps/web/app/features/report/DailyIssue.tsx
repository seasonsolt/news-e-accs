// A daily issue as one page worth forwarding: the lead told in the deck with ways to share the issue,
// one numbered list of the day's events to scan, and a column beside it to subscribe, share the
// issue's card and reach the other issues. The stories in full follow the list (ReportPaper).
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { distributionUrl } from "@aihot/contracts/distribution";
import type { ReportCitation, ReportDetail, ReportNavigationEntry } from "@aihot/contracts/site";
import { beijingTime } from "@aihot/contracts/time";
import { Badge } from "../../components/ui/Badge";
import { IntentLink } from "../../components/ui/IntentLink";
import { Sheet } from "../../components/ui/Sheet";
import { IconArrowUpRight, IconCheck, IconChevronRight, IconImage, IconShare } from "../../components/icons";
import { Link, useNavigate } from "../../lib/navigation";
import { Text, useLocale, useTranslate } from "../../lib/i18n";
import { localePath } from "../../lib/locale";
import { siteUrl } from "../../lib/seo";
import { outboundLink, recordEngagement } from "../../lib/engagement";
import { monthDayTime } from "../../lib/format";
import { shareOrCopy } from "../item/share";
import { useAt, withAt } from "../chrono/at";
import { windowStrip } from "../sky/light.ts";
import { SubscribeCta } from "../subscribe/SubscribeCta";
import { KindSwitch } from "./ReportNav";
import { metricItems, reportPath } from "./format";

const PosterSheet = lazy(() => import("../item/PosterSheet"));

const pad = (n: number) => String(n).padStart(2, "0");
const ENTRY_METRICS = new Set(["totalEvents", "totalStories"]);
const keyOf = (c: ReportCitation) => c.itemId ?? c.title;

/** The headline a daily is shared under: its lead, else its first story, else its own title. */
export function dailyHeadline(report: ReportDetail, leadStory: ReportCitation | null): string {
  return report.lead?.title ?? leadStory?.title ?? report.title;
}

/** The issue's share card (/og/reports/daily), opened on demand in the poster sheet. */
function useShareCard(report: ReportDetail, title: string) {
  const [requested, setRequested] = useState(false);
  const [open, setOpen] = useState(false);
  const sheet = requested && (
    <Suspense fallback={null}>
      <PosterSheet path={`/og/reports/daily/${report.key}.png`} name={`daily-${report.key}`} title={title} heading="分享图" wide open={open} onClose={() => setOpen(false)} />
    </Suspense>
  );
  return { sheet, show: () => { setRequested(true); setOpen(true); recordEngagement("share_click"); } };
}

/** Under the lead in the deck: its source and original, then the ways to pass the issue on. */
export function DailyDeckFoot({ report, leadStory }: { report: ReportDetail; leadStory: ReportCitation | null }) {
  const tx = useTranslate();
  const locale = useLocale();
  const title = dailyHeadline(report, leadStory);
  const card = useShareCard(report, title);
  const [copied, setCopied] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2400);
    return () => clearTimeout(timer);
  }, [copied]);
  // Built on click: the page's own origin is only known in the browser.
  const url = () => `${siteUrl()}${localePath(reportPath("daily", report.key), locale)}`;
  const copyLink = async () => {
    if (await shareOrCopy(title, url()) === "copied") setCopied(true);
  };
  const postOnX = () => {
    recordEngagement("share_click");
    window.open(`https://x.com/intent/post?text=${encodeURIComponent(title)}&url=${encodeURIComponent(distributionUrl(url(), "share"))}`, "_blank", "noopener,noreferrer");
  };
  const button = "deck-button is-compact tap-scale gap-2";
  const deckMetaLink = "inline-flex min-h-11 -my-2.5 items-center lg:my-0 lg:min-h-0";
  const sheetRow = "tap-row flex min-h-[52px] w-full items-center gap-3.5 px-5 py-3 text-left text-[16px] font-medium text-ink transition-colors";
  return (
    <div>
      {/* Phones: one clean action row (source + read story left, single Share pill opening a native bottom sheet right). */}
      <div className="flex items-center justify-between gap-3 lg:hidden">
        {leadStory ? (
          <p className="flex min-w-0 items-center gap-2 text-[13px] text-[var(--deck-dim)]">
            <span className="truncate font-medium text-[var(--deck-ink)]">{leadStory.sourceName}</span>
            <span className="shrink-0 text-[var(--deck-faint)]" aria-hidden="true">·</span>
            {leadStory.itemId ? (
              <IntentLink viewTransition to={`/items/${leadStory.itemId}`} className={`group ${deckMetaLink} shrink-0 gap-0.5 whitespace-nowrap transition-colors hover:text-[var(--deck-ink)]`}>
                <Text value="查看详细脉络" />
                <IconChevronRight size={13} />
              </IntentLink>
            ) : (
              <a href={leadStory.sourceUrl} target="_blank" rel="noopener noreferrer" {...outboundLink(leadStory.sourceUrl)} className={`group ${deckMetaLink} shrink-0 gap-0.5 whitespace-nowrap transition-colors hover:text-[var(--deck-ink)]`}>
                <Text value="原文" />
                <IconArrowUpRight size={12} />
              </a>
            )}
          </p>
        ) : <span />}
        <button type="button" className="deck-button is-compact tap-scale ml-auto min-h-11 shrink-0 gap-1.5 px-3.5 text-[13px]" onClick={() => setShareOpen(true)}>
          <IconShare size={15} />
          <Text value="分享" />
        </button>
      </div>

      {/* Desktop (>=961px): original full metadata line and inline share controls unchanged. */}
      <div className="hidden lg:flex lg:flex-col lg:gap-5">
        {leadStory && (
          <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-[var(--deck-dim)]">
            <span className="font-medium text-[var(--deck-ink)]">{leadStory.sourceName}</span>
            {leadStory.firstParty && <span className="rounded-full border border-current/45 px-2 text-[12px] font-medium leading-[18px]"><Text value="一手" /></span>}
            {!!leadStory.otherSources && (
              <>
                <span className="text-[var(--deck-faint)]" aria-hidden="true">·</span>
                {leadStory.storyId
                  ? <IntentLink viewTransition to={`/story/${leadStory.storyId}`} className={`${deckMetaLink} underline decoration-current/40 underline-offset-[3px] transition-colors hover:text-[var(--deck-ink)]`}>{tx("另有 {0} 家信源报道", leadStory.otherSources)}</IntentLink>
                  : <span>{tx("另有 {0} 家信源报道", leadStory.otherSources)}</span>}
              </>
            )}
            {leadStory.itemId && (
              <>
                <span className="text-[var(--deck-faint)]" aria-hidden="true">·</span>
                <IntentLink viewTransition to={`/items/${leadStory.itemId}`} className={`group ${deckMetaLink} gap-0.5 transition-colors hover:text-[var(--deck-ink)]`}>
                  <Text value="查看详细脉络" />
                  <IconChevronRight size={13} className="transition-transform duration-200 ease-[var(--spring-snappy)] group-hover:translate-x-0.5" />
                </IntentLink>
              </>
            )}
            <span className="text-[var(--deck-faint)]" aria-hidden="true">·</span>
            <a href={leadStory.sourceUrl} target="_blank" rel="noopener noreferrer" {...outboundLink(leadStory.sourceUrl)} className={`group ${deckMetaLink} gap-0.5 transition-colors hover:text-[var(--deck-ink)]`}>
              <Text value="原文" />
              <IconArrowUpRight size={12} className="transition-transform duration-200 ease-[var(--spring-snappy)] group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
            </a>
          </p>
        )}
        <div role="group" aria-label={tx("转发这期")} className="flex flex-wrap items-center gap-2 sm:gap-2.5">
          <button type="button" className={button} onClick={copyLink}>
            <span key={copied ? "ok" : "share"} className={`flex ${copied ? "anim-swap-in text-[var(--brass-hi)]" : ""}`}>
              {copied ? <IconCheck size={15} /> : <IconShare size={15} />}
            </span>
            <Text value="分享链接" />
          </button>
          <button type="button" className={button} onClick={postOnX}>
            <span aria-hidden="true" className="font-bold">𝕏</span><Text value="发到 X" />
          </button>
          {copied && <span role="status" className="text-[13px] font-medium text-[var(--brass-hi)]">{tx("链接已复制")}</span>}
        </div>
      </div>

      <Sheet open={shareOpen} onClose={() => setShareOpen(false)} title={tx("转发这期")}>
        <div className="divide-y divide-line-soft pt-1">
          <button type="button" className={sheetRow} onClick={copyLink}>
            <span className={`grid size-8 shrink-0 place-items-center rounded-control bg-well ${copied ? "text-ok" : "text-ink-3"}`}>
              {copied ? <IconCheck size={16} /> : <IconShare size={16} />}
            </span>
            <span className="min-w-0 flex-1"><Text value="分享链接" /></span>
            {copied && <span role="status" className="text-[13px] font-medium text-ok">{tx("链接已复制")}</span>}
          </button>
          <button type="button" className={sheetRow} onClick={() => { setShareOpen(false); postOnX(); }}>
            <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-control bg-well font-bold text-ink-3">𝕏</span>
            <span className="min-w-0 flex-1"><Text value="发到 X" /></span>
            <IconChevronRight size={16} className="shrink-0 text-ink-4" />
          </button>
          <button type="button" className={sheetRow} onClick={() => { setShareOpen(false); card.show(); }}>
            <span className="grid size-8 shrink-0 place-items-center rounded-control bg-well text-ink-3"><IconImage size={16} /></span>
            <span className="min-w-0 flex-1"><Text value="分享图" /></span>
            <IconChevronRight size={16} className="shrink-0 text-ink-4" />
          </button>
          {leadStory && (
            <a href={leadStory.sourceUrl} target="_blank" rel="noopener noreferrer" {...outboundLink(leadStory.sourceUrl)} onClick={() => setShareOpen(false)} className={sheetRow}>
              <span className="grid size-8 shrink-0 place-items-center rounded-control bg-well text-ink-3"><IconArrowUpRight size={16} /></span>
              <span className="min-w-0 flex-1"><Text value="原文" /></span>
              <span className="max-w-[40%] truncate text-[13px] font-normal text-ink-4">{leadStory.sourceName}</span>
            </a>
          )}
        </div>
      </Sheet>
      {card.sheet}
    </div>
  );
}

/**
 * The daily issue's 24-hour light strip: the sky's colours across the issue's window with one luminous mark
 * per event. Hovering or focusing previews an event; tapping anywhere on the bar picks the nearest mark so
 * crowded moments stay easy to reach on phones.
 */
export function DailyStrip({ report, leadStory }: { report: ReportDetail; leadStory: ReportCitation | null }) {
  const tx = useTranslate();
  const navigate = useNavigate();
  const barRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<number | null>(null);
  const leadKey = leadStory ? keyOf(leadStory) : null;
  const marks = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ key: string; title: string; publishedAt: string; time: string; href: string; isExternal: boolean; lead: boolean }> = [];
    for (const section of report.sections) {
      for (const c of section.items) {
        const k = keyOf(c);
        if (seen.has(k) || !c.available || !c.publishedAt || Number.isNaN(Date.parse(c.publishedAt))) continue;
        seen.add(k);
        const lead = k === leadKey;
        const href = c.itemId ? (lead ? `/items/${c.itemId}` : `#r-${c.itemId}`) : c.sourceUrl;
        list.push({ key: k, title: c.title, publishedAt: c.publishedAt, time: beijingTime(c.publishedAt), href, isExternal: !c.itemId, lead });
      }
    }
    return list;
  }, [report.sections, leadKey]);
  if (marks.length < 2 || !report.windowStart || !report.windowEnd) return null;
  const strip = windowStrip(report.windowStart, report.windowEnd, marks.map((m) => m.publishedAt));
  const current = active !== null ? marks[active] : null;
  const onBarClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!e.detail || !barRef.current) return;
    const links = [...barRef.current.querySelectorAll<HTMLAnchorElement>("a[data-strip-mark]")];
    if (!links.length) return;
    e.preventDefault();
    let best = 0, bestDist = Infinity;
    for (let i = 0; i < links.length; i++) {
      const r = links[i]!.getBoundingClientRect();
      const d = Math.abs(r.left + r.width / 2 - e.clientX);
      if (d < bestDist) { bestDist = d; best = i; }
    }
    setActive(best);
    const chosen = marks[best]!;
    if (chosen.href.startsWith("#")) {
      const target = document.getElementById(chosen.href.slice(1));
      if (target) target.scrollIntoView({ behavior: "smooth" });
      else window.location.hash = chosen.href;
    } else if (!chosen.isExternal) {
      navigate(chosen.href);
    } else {
      window.open(chosen.href, "_blank", "noopener,noreferrer");
    }
  };
  return (
    <section className="daily-strip" aria-label={tx("这 24 小时的事件分布")}>
      <div
        ref={barRef}
        className="daily-strip-bar touch-pan-y"
        style={{ "--hours": strip.gradient } as CSSProperties}
        onClick={onBarClick}
        onPointerLeave={() => setActive(null)}
      >
        {marks.map((m, i) => {
          const label = `${m.time} · ${m.title}`;
          const common = {
            "data-strip-mark": i,
            "data-active": active === i || undefined,
            "data-lead": m.lead || undefined,
            style: { left: `${strip.places[i]!.toFixed(2)}%` } as CSSProperties,
            "aria-label": label,
            onPointerEnter: () => setActive(i),
            onFocus: () => setActive(i),
            onBlur: () => setActive((prev) => (prev === i ? null : prev)),
          };
          return m.isExternal ? (
            <a key={m.key} href={m.href} target="_blank" rel="noopener noreferrer" {...common} />
          ) : (
            <Link key={m.key} to={m.href} {...common} />
          );
        })}
      </div>
      <p className="daily-strip-caption">
        <span>{tx(monthDayTime(report.windowStart))}</span>
        <output aria-live="polite">
          {current ? `${current.time} · ${current.title}` : tx("{0} 件事，落在这 24 小时里", marks.length)}
        </output>
        <span>{tx(monthDayTime(report.windowEnd))}</span>
      </p>
    </section>
  );
}

/**
 * Every event of the day in one numbered list, by the issue's sections, then the briefs. An event in the
 * issue's pages jumps to its story there; the lead, told in the deck, opens its own page.
 */
export function TodayList({ report, leadStory, leadRelated }: { report: ReportDetail; leadStory: ReportCitation | null; leadRelated?: ReactNode }) {
  const tx = useTranslate();
  // A story cited in two sections is listed once, where it first appears; numbering runs across sections.
  const seen = new Set<string>();
  let n = 0;
  const groups = report.sections.flatMap((s) => {
    const items = s.items.filter((c) => {
      if (seen.has(keyOf(c))) return false;
      seen.add(keyOf(c));
      return true;
    });
    return items.length > 0 ? [{ label: s.label, items: items.map((c) => ({ c, n: ++n })) }] : [];
  });
  // The count is the heading's; the other figures go beside it.
  const figures = metricItems(report.metrics).filter((m) => !ENTRY_METRICS.has(m.key) && m.value > 0).map((m) => tx(`{0} ${m.unit}`, m.value));
  if (report.flashes.length > 0) figures.push(tx("另有 {0} 条快讯", report.flashes.length));
  const lead = leadStory ? keyOf(leadStory) : null;
  return (
    <section id="today" aria-labelledby="today-title" className="scroll-mt-[calc(var(--bar-h)+1.5rem)] pt-5 lg:pt-4">
      <header className="relative flex flex-wrap items-baseline gap-x-4 gap-y-1 border-b-2 border-ink/70 pb-3 after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-[5px] after:h-px after:bg-line-strong dark:border-line-strong dark:after:bg-line lg:pb-3.5">
        <h2 id="today-title" className="num text-[22px] font-black tracking-[-0.025em] text-ink lg:text-[24px] @[880px]:text-[28px]">{tx("今天这 {0} 件事", n)}</h2>
        {figures.length > 0 && <p className="num hidden text-[13px] text-ink-4 lg:block">{figures.join(" · ")}</p>}
      </header>
      {groups.map((g, i) => (
        <div key={g.label} className="pt-6 lg:pt-9">
          <p className="flex items-center gap-2.5 pb-2 text-[12px] font-semibold tracking-[0.14em] uppercase text-[var(--accent)] lg:pb-2.5">
            <span className="mono text-[12px] font-bold tracking-normal">{pad(i + 1)}</span>
            <span>{g.label}</span>
          </p>
          <ol>
            {g.items.map(({ c, n: no }) => (
              <li key={keyOf(c)} className="border-b border-line-soft/80">
                <Entry c={c} no={no} lead={keyOf(c) === lead} />
                {keyOf(c) === lead && leadRelated}
              </li>
            ))}
          </ol>
        </div>
      ))}
      {report.flashes.length > 0 && (
        <div className="pt-6 lg:pt-9">
          <p className="flex items-center gap-2.5 pb-2.5 text-[12px] font-semibold tracking-[0.14em] uppercase text-[var(--accent)]">
            <span className="mono text-[12px] font-bold tracking-normal">{pad(groups.length + 1)}</span>
            <Text value="快讯" />
          </p>
          <ul>
            {report.flashes.map((f, i) => (
              <li key={`${keyOf(f)}-${i}`} className="tap-row flex min-h-11 gap-3.5 border-b border-line-soft/80 py-3.5 text-[14px] leading-[1.68] transition-colors lg:min-h-0 lg:-mx-2.5 lg:rounded-tile lg:px-2.5 lg:hover:bg-[color-mix(in_srgb,var(--surface-2)_46%,transparent)]">
                <span className="mt-[10px] ml-[22px] size-1.5 shrink-0 rounded-full bg-[var(--accent)]/80" aria-hidden="true" />
                <span className="min-w-0">
                  {!f.available ? <span className="text-ink-4 line-through">{f.title}</span>
                    : f.itemId ? <Link viewTransition to={`/items/${f.itemId}`} className="inline-block py-1 text-ink-2 transition-colors hover:text-[var(--accent)] lg:py-0">{f.title}</Link>
                    : <span className="text-ink-2">{f.title}</span>}
                  {f.available && <span className="ml-2 text-[12px] text-ink-4">{f.sourceName}</span>}
                  {f.available && f.followUp && <Badge className="ml-2 align-[1px]"><Text value="跟进" /></Badge>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function Entry({ c, no, lead }: { c: ReportCitation; no: number; lead: boolean }) {
  const body = (
    <>
      <span className={`mono w-7 shrink-0 pt-0.5 text-right text-[20px] font-black leading-[1.1] tracking-[-0.04em] ${c.available ? "text-[var(--accent)]" : "text-ink-4"}`}>{no}</span>
      <span className="min-w-0 flex-1">
        <span className={`line-clamp-2 block text-[16px] font-[620] leading-[1.48] tracking-[-0.01em] [overflow-wrap:anywhere] lg:line-clamp-none ${c.available ? "text-ink transition-[color,transform] duration-200 ease-[var(--spring-snappy)] group-hover:translate-x-0.5 group-hover:text-[var(--accent)]" : "text-ink-4 line-through"}`}>{c.title}</span>
        {c.available && (
          <span className="mt-1.5 flex items-center gap-1.5 text-[12px] text-ink-4 lg:mt-2 lg:flex-wrap">
            {(lead || c.firstParty || c.followUp) && (
              <span className="hidden items-center gap-1.5 lg:inline-flex">
                {lead && <Badge tone="accent"><Text value="头条" /></Badge>}
                {c.firstParty && <Badge tone="ok"><Text value="一手" /></Badge>}
                {c.followUp && <Badge><Text value="跟进" /></Badge>}
              </span>
            )}
            <span className="truncate">{c.sourceName}</span>
          </span>
        )}
      </span>
    </>
  );
  const row = "group tap-row flex items-start gap-4 py-4 transition-colors lg:-mx-3 lg:rounded-tile lg:px-3 lg:py-5 lg:hover:bg-[color-mix(in_srgb,var(--surface-2)_46%,transparent)]";
  if (!c.available) return <div className={row}>{body}</div>;
  if (c.itemId) return <Link viewTransition={lead} to={lead ? `/items/${c.itemId}` : `#r-${c.itemId}`} className={row}>{body}</Link>;
  return <a href={c.sourceUrl} target="_blank" rel="noopener noreferrer" {...outboundLink(c.sourceUrl)} className={row}>{body}</a>;
}

/**
 * Beside the issue on desktop: the kind switch, then subscribe, the share card and the other issues,
 * which follow the reader when the window is tall enough to show them whole. On a phone it sits
 * between the list and the stories, and only the subscribe card shows.
 */
export function DailyAside({ report, index, leadStory, className = "" }: { report: ReportDetail; index: ReportNavigationEntry[]; leadStory: ReportCitation | null; className?: string }) {
  const tx = useTranslate();
  const locale = useLocale();
  const at = useAt();
  const headline = dailyHeadline(report, leadStory);
  const card = useShareCard(report, headline);
  const previewRef = useRef<HTMLImageElement>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  useEffect(() => {
    setPreviewFailed(false);
  }, [report.key, locale]);
  useEffect(() => {
    const img = previewRef.current;
    if (img?.complete && img.naturalWidth === 0) setPreviewFailed(true);
  }, [report.key, locale, previewFailed]);
  const others = index.filter((e) => e.key !== report.key).slice(0, 5);
  return (
    <aside aria-label={tx("订阅与往期")} className={`min-w-0 pt-7 lg:pt-4 ${className}`}>
      <div className="mb-7 hidden lg:block"><KindSwitch kind="daily" /></div>
      <div className="flex flex-col gap-7 lg:[@media(min-height:1010px)]:sticky lg:[@media(min-height:1010px)]:top-[calc(var(--bar-h)+1.5rem)]">
        <SubscribeCta source="daily_inline" place="aside" />
        <section aria-labelledby="share-card" className="hidden lg:block">
          <h2 id="share-card" className="text-[13px] font-semibold tracking-[0.04em] text-ink-3"><Text value="分享图" /></h2>
          <button type="button" onClick={card.show} className="group mt-2.5 block w-full overflow-hidden rounded-card border border-line bg-bg-sunk text-left shadow-[var(--shadow-card)] card-hover hover:border-accent/60">
            {previewFailed ? (
              <div className="flex aspect-[1200/630] w-full flex-col justify-between bg-[linear-gradient(145deg,var(--deck-2),var(--deck))] p-4 text-[var(--deck-ink)]">
                <div className="flex items-center justify-between gap-2 text-[12px] font-medium tracking-[0.14em] uppercase text-[var(--brass-hi)]">
                  <span className="mono">AI <Text value="日报" /> · {report.key}</span>
                  <IconImage size={14} className="opacity-75" />
                </div>
                <p className="line-clamp-3 font-display text-[18px] font-bold leading-[1.35] text-[var(--deck-ink)]">{headline}</p>
              </div>
            ) : (
              <img
                ref={previewRef}
                src={`/og/reports/daily/${report.key}.png?lang=${locale}`}
                alt={tx("{0} · 分享图", headline)}
                width={1200}
                height={630}
                loading="lazy"
                decoding="async"
                onError={() => setPreviewFailed(true)}
                className="block aspect-[1200/630] w-full object-cover transition-transform duration-400 ease-[var(--spring-smooth)] group-hover:scale-[1.015]"
              />
            )}
          </button>
          <p className="mt-2 text-[12px] leading-relaxed text-ink-4"><Text value="手机上长按保存，发到微信群或朋友圈。" /></p>
        </section>
        {others.length > 0 && (
          <nav aria-labelledby="daily-others" className="hidden lg:block">
            <h2 id="daily-others" className="border-b-2 border-line-strong pb-2 text-[12px] font-semibold tracking-[0.28em] uppercase text-ink"><Text value="往期" /></h2>
            <ul>
              {others.map((e) => (
                <li key={e.key}>
                  <IntentLink to={withAt(reportPath("daily", e.key), at)} className="group flex gap-3 border-b border-line py-2.5 text-[14px] leading-[1.55] transition-colors lg:-mx-2 lg:rounded-tile lg:px-2 lg:hover:bg-bg-sunk/60">
                    <span className="mono w-11 shrink-0 pt-px text-[12px] text-ink-4">{e.key.slice(5)}</span>
                    <span className="line-clamp-2 min-w-0 text-ink-2 transition-colors group-hover:text-accent">{e.title ?? e.key}</span>
                  </IntentLink>
                </li>
              ))}
            </ul>
            <IntentLink to={withAt("/daily/archive", at)} className="group mt-3 inline-flex items-center gap-0.5 text-[13px] font-medium text-accent transition-colors hover:text-accent-ink">
              <Text value="日报合订本" />
              <IconChevronRight size={14} className="transition-transform duration-200 ease-[var(--spring-snappy)] group-hover:translate-x-0.5" />
            </IntentLink>
          </nav>
        )}
      </div>
      {card.sheet}
    </aside>
  );
}
