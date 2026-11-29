import { Link } from "../../lib/navigation";
import { contentFetch } from "../../lib/content-fetch";
import { Text, useTranslate } from "../../lib/i18n";
// Duplicate reports of one news fact. Desktop expands inline; phones use a sheet.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { Collapse } from "../../components/ui/Presence";
import { Sheet } from "../../components/ui/Sheet";
import type { GroupInfo, GroupReport, GroupReportsResponse, TimelineFilters } from "@aihot/contracts/site";
import { IconArrowUpRight, IconChevronDown, IconChevronRight } from "../../components/icons";
import { monthDayTime } from "../../lib/format";
import { useReadSet } from "../../lib/local-state";
import { readTone } from "./parts";
import { isReload } from "../../lib/restore";
import { listPath, filterParams } from "../../lib/seo";
import { sessionCache } from "../../lib/session-cache";
import { outboundLink } from "../../lib/engagement";

export const reportsUrl = (factId: string, filters: TimelineFilters | undefined) =>
  listPath(`/api/site/groups/${encodeURIComponent(factId)}/reports`, filters ? filterParams(filters) : {});

function useGroupLabel() {
  const tx = useTranslate();
  return (group: GroupInfo) => (group.additionalSourceCount > 0 ? tx("另有 {0} 家信源报道", group.additionalSourceCount) : tx("{0} 篇报道", group.reportCount));
}

// The groups left open in each history entry, with what they showed (null: still loading): back from an
// item finds them open again. In memory for back within the app; in session storage for a page the
// browser reloaded on back/forward.
const openGroups = sessionCache<{ savedAt: number; groups: Record<string, GroupReport[] | null> }>("aihot:open-groups:", 30 * 60 * 1000);

/** Keeps what an open group shows for its history entry; `undefined` forgets a closed one. */
function remember(entry: string, key: string, reports: GroupReport[] | null | undefined) {
  const groups = openGroups.peek(entry)?.groups;
  // Most groups are never opened: nothing to read or write for them.
  if (reports === undefined && !(groups && key in groups)) return;
  const next = { ...(groups ?? openGroups.read(entry)?.groups) };
  if (reports === undefined) delete next[key];
  else next[key] = reports;
  openGroups.set(entry, { savedAt: Date.now(), groups: next });
}

/**
 * A fact's reports under the list's filters, read by `load`. Read `again` (on return), the rows shown stay
 * until the new ones arrive, and a group with no reports left shows none.
 */
export function useReports(url: string, saved: GroupReport[] | null = null) {
  const [state, setState] = useState({ url, reports: saved, loading: false, error: false });
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [url]);
  const current = state.url === url ? state : { url, reports: null, loading: false, error: false };
  const load = async (again = false) => {
    request.current?.abort();
    const controller = (request.current = new AbortController());
    setState((s) => ({ url, reports: s.url === url ? s.reports : null, loading: true, error: false }));
    try {
      const res = await contentFetch(url, { signal: controller.signal });
      if (!res.ok && !(again && res.status === 404)) throw new Error(String(res.status));
      const reports = res.ok ? ((await res.json()) as GroupReportsResponse).reports : [];
      if (!controller.signal.aborted) setState({ url, reports, loading: false, error: false });
    } catch {
      if (!controller.signal.aborted) setState((s) => ({ ...s, loading: false, error: !s.reports }));
    }
  };
  const restore = (reports: GroupReport[] | null) => setState({ url, reports, loading: false, error: false });
  return { ...current, load, restore };
}

function Toggle({ open, onToggle, children }: { open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onToggle();
      }}
      className={`relative z-10 inline-flex min-h-7 items-center gap-1 rounded-full border px-2.5 py-0.5 text-[12px] font-medium transition-[color,background-color,border-color,transform] duration-200 ease-[var(--spring-snappy)] active:scale-[0.98] ${open ? "border-accent/30 bg-accent-softer text-accent-ink" : "border-line-soft bg-bg-sunk/65 text-ink-3 hover:border-line-strong hover:bg-bg-sunk hover:text-accent-ink"}`}
    >
      {children}
      <IconChevronDown size={12.5} className={`text-ink-4 transition-transform duration-200 ease-[var(--spring-snappy)] ${open ? "rotate-180 text-accent-ink" : ""}`} />
    </button>
  );
}

function Panel({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <Collapse open={open} className="relative z-10">
      <div className="mt-2 rounded-tile border border-line-soft bg-well px-3.5 py-1.5">{children}</div>
    </Collapse>
  );
}

function LoadState({ loading, error, onRetry, empty }: { loading: boolean; error: boolean; onRetry: () => void; empty: boolean }) {
  if (loading && empty) return <div className="space-y-2 py-1">{[0, 1].map((i) => <div key={i} className="skeleton h-4" />)}</div>;
  if (error) return <button type="button" onClick={onRetry} className="min-h-11 py-1 text-[12.5px] text-hot lg:min-h-0"><Text value="暂时无法加载，点此重试" /></button>;
  return null;
}

/** Shared state for a fact's duplicate-source drawer so triggers and drawers can compose on one action strip. */
export function useGroupSources(group: GroupInfo | null | undefined, filters: TimelineFilters | undefined, parentId: string) {
  const labelOf = useGroupLabel();
  const entry = useLocation().key;
  const active = !!group && (group.additionalSourceCount > 0 || group.reportCount > 1);
  const key = active ? `${group.factId}|${parentId}` : "";
  const saved = active ? openGroups.peek(entry)?.groups[key] : undefined;
  const [open, setOpen] = useState(saved !== undefined);
  const reports = useReports(active ? reportsUrl(group.factId, filters) : "", saved ?? null);
  useEffect(() => {
    if (!active) return;
    const inMemory = openGroups.peek(entry)?.groups[key];
    const restored = inMemory !== undefined ? inMemory : isReload() ? undefined : openGroups.read(entry)?.groups[key];
    if (restored === undefined) return;
    if (inMemory === undefined) {
      setOpen(true);
      reports.restore(restored);
    }
    void reports.load(true);
  }, [active, entry, key]);
  useEffect(() => {
    if (!active) return;
    remember(entry, key, open ? reports.reports : undefined);
  }, [active, entry, key, open, reports.reports]);
  const toggle = () => {
    if (!active) return;
    setOpen(!open);
    if (!open && !reports.reports && !reports.loading) void reports.load();
  };
  const others = (reports.reports ?? []).filter((r) => r.id !== parentId);
  return {
    active,
    open: active && open,
    toggle,
    label: active ? labelOf(group) : "",
    others,
    loading: reports.loading,
    error: reports.error,
    reload: () => reports.load(),
  };
}

export function GroupSourcesToggle({ open, onToggle, label }: { open: boolean; onToggle: () => void; label: string }) {
  return <Toggle open={open} onToggle={onToggle}>{label}</Toggle>;
}

export function GroupSourcesPanel({ open, others, loading, error, onRetry }: { open: boolean; others: GroupReport[]; loading: boolean; error: boolean; onRetry: () => void }) {
  const tx = useTranslate();
  const read = useReadSet();
  return (
    <Panel open={open}>
      <ul className="divide-y divide-line-soft/80">
        {others.map((r) => (
          <li key={r.id} className="group/row -mx-1.5 flex items-baseline gap-2.5 rounded-control px-1.5 py-1.5 text-[13px] transition-colors hover:bg-surface/75">
            <span className="w-[108px] shrink-0 truncate text-[12px] text-ink-4">{r.source.name}</span>
            <Link viewTransition to={`/items/${r.id}`} className={`min-w-0 flex-1 truncate transition-colors hover:text-accent ${readTone(read.has(r.id), "text-ink-2")}`}>
              {r.title}
            </Link>
            <a href={r.originalUrl} target="_blank" rel="noopener noreferrer" {...outboundLink(r.originalUrl)} aria-label={tx("打开原文")} className="shrink-0 text-ink-4 opacity-60 transition-[color,opacity] hover:text-accent group-hover/row:opacity-100">
              <IconArrowUpRight size={13} />
            </a>
          </li>
        ))}
      </ul>
      <LoadState loading={loading} error={error} empty={others.length === 0} onRetry={onRetry} />
    </Panel>
  );
}

/** "另外 N 家也报道了": the other reports of the fact the card stands for, behind a toggle. */
export function GroupSources({ group, filters, parentId }: { group: GroupInfo; filters?: TimelineFilters; parentId: string }) {
  const g = useGroupSources(group, filters, parentId);
  return (
    <div>
      <GroupSourcesToggle open={g.open} onToggle={g.toggle} label={g.label} />
      <GroupSourcesPanel open={g.open} others={g.others} loading={g.loading} error={g.error} onRetry={g.reload} />
    </div>
  );
}

/** Phones: the same duplicate reports as the desktop expansion. */
export function GroupButton({ group, filters, parentId }: { group: GroupInfo; filters?: TimelineFilters; parentId: string }) {
  const labelOf = useGroupLabel();
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setMounted(true);
          setOpen(true);
        }}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="relative z-10 mt-2.5 flex min-h-11 w-full items-center justify-between rounded-tile border border-line-soft bg-well/90 px-3.5 py-2 text-left text-[12.5px] font-medium text-ink-3 transition-[background-color,transform] duration-150 ease-[var(--spring-snappy)] active:scale-[0.99] active:bg-bg-muted lg:hidden"
      >
        {labelOf(group)}
        <IconChevronRight size={14} />
      </button>
      {mounted && <GroupSheet open={open} onClose={() => setOpen(false)} group={group} filters={filters} parentId={parentId} />}
    </>
  );
}

function GroupSheet({ open, onClose, group, filters, parentId }: {
  open: boolean;
  onClose: () => void;
  group: GroupInfo;
  filters?: TimelineFilters;
  parentId: string;
}) {
  const tx = useTranslate();
  const reports = useReports(reportsUrl(group.factId, filters));
  useEffect(() => {
    if (open && !reports.reports && !reports.loading && !reports.error) void reports.load();
  }, [open]);
  const others = (reports.reports ?? []).filter((r) => r.id !== parentId);
  const read = useReadSet();
  return (
    <Sheet open={open} onClose={onClose} title={tx("同一新闻的其他报道")}>
      <div className="px-5">
        <ul className="divide-y divide-line-soft">
          {others.map((r) => (
            <li key={r.id} className="flex items-start gap-2 py-3">
              <Link viewTransition to={`/items/${r.id}`} className="min-w-0 flex-1 active:opacity-60">
                <span className="block text-[12.5px] text-ink-4">
                  {r.source.name} · <span className="num">{tx(monthDayTime(r.timelineAt))}</span>
                </span>
                <span className={`mt-0.5 line-clamp-2 text-[15px] leading-[1.5] ${readTone(read.has(r.id), "text-ink-2")}`}>{r.title}</span>
              </Link>
              <a href={r.originalUrl} target="_blank" rel="noopener noreferrer" {...outboundLink(r.originalUrl)} aria-label={tx("打开原文")} className="-mr-2 grid size-11 shrink-0 place-items-center rounded-full text-ink-4 active:bg-bg-sunk">
                <IconArrowUpRight size={16} />
              </a>
            </li>
          ))}
        </ul>
        <div className="py-2">
          <LoadState loading={reports.loading} error={reports.error} empty={others.length === 0} onRetry={() => reports.load()} />
        </div>
      </div>
    </Sheet>
  );
}
