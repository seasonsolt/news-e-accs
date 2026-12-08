import type { AdminMe } from "@aihot/contracts/admin";
import {
  DELIVERY_EMOTIONS,
  FALLBACK_GRAPHICS,
  isStoryboardV2,
  SFX_CUES,
  VISUAL_BEAT_TYPES,
  VISUAL_INTENT_KINDS,
  WECHAT_VIDEO_LIMITS,
  type DeliveryEmotion,
  type EpisodeArchetype,
  type FallbackGraphic,
  type SfxCue,
  type StoryboardBeat,
  type VideoVisualStyle,
  type VisualBeatType,
  type VisualIntentKind,
  type WechatVideoStoryboard,
} from "@aihot/contracts/wechat-video";
import { EDITION_TIMES, SITE } from "@aihot/site";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useRevalidator, useRouteLoaderData } from "react-router";
import type { Route } from "./+types/wechat";
import { useAdminAction } from "../../features/admin/action";
import { toast } from "../../features/admin/toast";
import { Badge, Button, Card, Empty } from "../../features/admin/ui";
import { adminGet } from "../../lib/admin.server";
import { copyText, copyRich } from "../../lib/clipboard";

// The shapes of packages/backend/src/admin/wechat.ts.
interface ColumnEntry {
  key: string;
  section: string;
  sourceName: string;
  added: boolean;
  hidden: boolean;
  title: string;
  body: string | null;
  comment: string | null;
  /** The date of the earlier daily that carried the event, and what is new since. */
  followUp?: string;
  followUpNote: string | null;
  /** The entry's topic, by its place in the article's topics; null when it stands alone. */
  topic: number | null;
  generated: { title: string; body: string | null; comment: string | null; followUpNote: string | null; topic: number | null };
}

interface WechatEdits {
  title?: string;
  digest?: string;
  theme?: string;
  order?: string[];
  hidden?: string[];
  entries?: Record<string, { title?: string; body?: string; comment?: string; followUpNote?: string }>;
  topicTitles?: Record<string, string>;
  topicOf?: Record<string, number>;
}

interface WechatArticle {
  title: string;
  digest: string;
  defaults: { title: string; digest: string };
  readMoreUrl: string;
  theme: string;
  html: string;
  text: string;
  entries: ColumnEntry[];
  topics: Array<{ title: string; generated: string }>;
  counts: { daily: number; added: number; commented: number };
}

interface Illustration {
  status: "queued" | "drawing" | "done" | "failed";
  /** While work is under way, what was asked: "source" (find) or "drawn". */
  origin: "drawn" | "uploaded" | "source" | "web";
  prompt: string | null;
  error: string | null;
  credit: string | null;
  url: string | null;
  requestedBy: string | null;
  updatedAt: string;
}

interface Video {
  status: "queued" | "writing" | "done" | "failed";
  script: WechatVideoStoryboard | null;
  error: string | null;
  requestedBy: string | null;
  editedBy: string | null;
  updatedAt: string;
}

type WechatExport =
  | { date: string; status: "no_report" | "empty" }
  | { date: string; status: "not_ready"; reason: string }
  | {
      date: string; status: "ready"; minimum: number; revision: number; edits: WechatEdits; article: WechatArticle;
      limits: { title: number; digest: number }; themes: Array<{ key: string; label: string }>;
      coverUrl: string;
      push: { enabled: boolean; configured: boolean; pushedAt: string | null; pushedRevision: number | null; pushedBy: string | null; imagesChanged: boolean };
      illustrations: Record<string, Illustration>;
      drawingUnavailable: string | null;
      video: Video | null;
      videoUnavailable: string | null;
      videoEntries: number;
    };

type Ready = Extract<WechatExport, { status: "ready" }>;

interface IssueRow {
  date: string; issueNumber: number; edited: boolean; updatedAt: string | null; updatedBy: string | null; comments: number; pushedAt: string | null;
}

export async function loader({ request }: Route.LoaderArgs) {
  const [issue, issues] = await Promise.all([
    adminGet<WechatExport>(request, `/api/admin/wechat${new URL(request.url).search}`),
    adminGet<{ rows: IssueRow[] }>(request, "/api/admin/wechat/issues"),
  ]);
  return { issue, issues: issues.rows };
}

export const meta: Route.MetaFunction = () => [{ title: `公众号 · ${SITE.name} 后台` }];

const UNAVAILABLE: Record<string, string> = {
  no_report: "这一天还没有日报。",
  empty: "这一天的日报没有可展示的条目。",
  "edition not ready": "中文版日报还没生成好，稍后再来。",
  "citation edition not ready": "日报里还有条目没翻译成中文，稍后再来。",
};

/** How long typing pauses before the issue is saved. */
const SAVE_AFTER_MS = 800;
/** How often the page asks again while a picture is being drawn or a script written. */
const DRAWING_POLL_MS = 5000;
/** The api takes requests up to 10 MB; a picture travels as base64 (4/3 of its size). */
const UPLOAD_MAX_BYTES = 7 * 1024 * 1024;
const chars = (s: string) => Array.from(s).length;
const WEEKDAYS = "日一二三四五六";

function dayLabel(date: string) {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return `${m}月${d}日 周${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}`;
}



function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function Icon({ d, size = 16, className = "" }: { d: ReactNode; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`shrink-0 ${className}`}>
      {d}
    </svg>
  );
}
const ICONS = {
  left: <path d="m15 18-6-6 6-6" />,
  right: <path d="m9 18 6-6-6-6" />,
  up: <path d="m18 15-6-6-6 6" />,
  down: <path d="m6 9 6 6 6-6" />,
  copy: <><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></>,
  send: <><path d="m22 2-7 20-4-9-9-4Z" /><path d="M22 2 11 13" /></>,
  eye: <><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" /></>,
  eyeOff: <><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" /><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" /><path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" /><path d="m2 2 20 20" /></>,
  image: <><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" /></>,
  spark: <path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z" />,
  alert: <><circle cx="12" cy="12" r="10" /><path d="M12 8v4" /><path d="M12 16h.01" /></>,
};

function Counter({ value, max }: { value: string; max: number }) {
  const n = chars(value);
  return <span className={`num text-[12px] ${n > max ? "font-semibold text-hot" : "text-ink-4"}`}>{n} / {max}</span>;
}

/** A row of mutually exclusive choices. */
function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: Array<{ key: T; label: ReactNode }>; onChange: (v: T) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="inline-flex gap-0.5 rounded-[9px] bg-bg-sunk p-[3px]">
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          aria-pressed={value === o.key}
          onClick={() => onChange(o.key)}
          className={`inline-flex h-[30px] items-center gap-1.5 rounded-[7px] px-3 text-[13px] font-medium ${value === o.key ? "bg-raised text-ink shadow-sm" : "text-ink-3 hover:text-ink"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const IconButton = ({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) => (
  <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick}
    className="inline-flex size-8 items-center justify-center rounded-[7px] text-ink-3 hover:bg-bg-sunk hover:text-ink disabled:pointer-events-none disabled:opacity-30">
    {children}
  </button>
);

const FIELD = "w-full rounded-control bg-raised px-3 py-2 text-[14px] leading-relaxed text-ink ring-1 ring-line outline-none transition-shadow placeholder:text-ink-4 focus:ring-2 focus:ring-accent";

/** The issue picker: the previous and next daily, and any of the recent ones. */
function IssueSwitcher({ rows, current }: { rows: IssueRow[]; current: string }) {
  const navigate = useNavigate();
  const at = rows.findIndex((r) => r.date === current);
  const newer = at > 0 ? rows[at - 1] : undefined;
  const older = at >= 0 ? rows[at + 1] : rows[0];
  const listed = at >= 0 ? rows : [{ date: current, issueNumber: 0, edited: false, updatedAt: null, updatedBy: null, comments: 0, pushedAt: null }, ...rows];
  const arrow = "inline-flex size-9 items-center justify-center rounded-control text-ink-3 hover:bg-bg-sunk hover:text-ink";
  return (
    <nav aria-label="切换期数" className="flex items-center gap-1">
      {older ? <Link to={`?date=${older.date}`} className={arrow} aria-label="上一期"><Icon d={ICONS.left} /></Link> : <span className={`${arrow} opacity-30`}><Icon d={ICONS.left} /></span>}
      <label className="relative">
        <span className="sr-only">期数</span>
        <select
          value={current}
          onChange={(ev) => navigate(`?date=${ev.target.value}`)}
          className="num h-9 appearance-none rounded-control bg-surface py-0 pl-3 pr-8 text-[14px] font-semibold text-ink ring-1 ring-line-strong outline-none focus:ring-2 focus:ring-accent"
        >
          {listed.map((r) => (
            <option key={r.date} value={r.date}>
              {dayLabel(r.date)}{r.issueNumber ? ` · 第 ${r.issueNumber} 期` : ""}{r.pushedAt ? " · 已推送" : r.edited ? " · 已编辑" : ""}
            </option>
          ))}
        </select>
        <Icon d={ICONS.down} size={14} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-3" />
      </label>
      {newer ? <Link to={`?date=${newer.date}`} className={arrow} aria-label="下一期"><Icon d={ICONS.right} /></Link> : <span className={`${arrow} opacity-30`}><Icon d={ICONS.right} /></span>}
    </nav>
  );
}

/** The page's top bar: what is open, how to get to another issue, and the issue's main actions. */
function TopBar({ rows, current, actions, banner }: { rows: IssueRow[]; current: string; actions?: ReactNode; banner?: ReactNode }) {
  return (
    <header className="z-30 border-b border-line bg-bg/95 backdrop-blur lg:sticky lg:top-0">
      <div className="mx-auto flex max-w-[1680px] flex-wrap items-center gap-x-5 gap-y-3 px-4 py-3 sm:px-6 lg:px-8">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          <div className="shrink-0">
            <div className="text-[12px] text-ink-4">公众号工作台</div>
            <h1 className="text-[19px] font-semibold leading-tight tracking-tight text-ink">AI 早报</h1>
          </div>
          <div className="sm:border-l sm:border-line sm:pl-3"><IssueSwitcher rows={rows} current={current} /></div>
        </div>
        {actions && <div className="ml-auto flex flex-wrap items-center gap-2.5">{actions}</div>}
      </div>
      {banner}
    </header>
  );
}

function Banner({ tone, children }: { tone: "warn" | "muted"; children: ReactNode }) {
  return (
    <div className={`border-t ${tone === "warn" ? "border-amber/30 bg-amber-soft text-amber-ink" : "border-line bg-bg-sunk text-ink-2"}`}>
      <div className="mx-auto flex max-w-[1680px] items-center gap-2.5 px-4 py-2 text-[13px] leading-relaxed sm:px-6 lg:px-8">
        <Icon d={ICONS.alert} size={15} />
        <span>{children}</span>
      </div>
    </div>
  );
}

/** The server's address on the 公众号's IP allowlist; the draft API answers no other. */
const SERVER_IP = "154.17.4.14";
const PUSHED: Record<string, string> = {
  created: "已放进公众号草稿箱",
  updated: "已更新草稿箱里的这篇",
  recreated: "原来的草稿已不在草稿箱，已重新放进去",
};

/** The editor's working copy of one issue. */
interface Draft {
  title: string;
  digest: string;
  theme: string;
  /** The topics' headings, by place. */
  topics: string[];
  items: Array<ColumnEntry & { body: string; comment: string; followUpNote: string }>;
}
type Item = Draft["items"][number];

function draftOf(d: Ready): Draft {
  return {
    title: d.edits.title ?? "",
    digest: d.edits.digest ?? "",
    theme: d.article.theme,
    topics: d.article.topics.map((t) => t.title),
    items: d.article.entries.map((e) => ({ ...e, body: e.body ?? "", comment: e.comment ?? "", followUpNote: e.followUpNote ?? "" })),
  };
}

/** The items as the article prints them (as the server does): each topic gathered where its first entry stands, the rest after the topics. */
function gather(items: Item[]): Item[] {
  const first = new Map<number, number>();
  items.forEach((e, i) => { if (e.topic !== null && !first.has(e.topic)) first.set(e.topic, i); });
  const opening = Math.min(items.length, ...first.values());
  return items
    .map((e, i) => ({ e, at: e.topic !== null ? first.get(e.topic)! : i < opening ? i : items.length + i, i }))
    .sort((a, b) => a.at - b.at || a.i - b.i)
    .map(({ e }) => e);
}

/** The heading shown above row `k`: its topic's where a topic starts, 「其他消息」 where the entries in no topic follow them. */
function headingAt(items: Item[], topics: string[], k: number): { topic: number | null; title: string } | null {
  const e = items[k]!;
  const before = k > 0 ? items[k - 1]!.topic : null;
  if (e.topic !== null) return e.topic !== before || k === 0 ? { topic: e.topic, title: topics[e.topic] ?? "" } : null;
  return before !== null ? { topic: null, title: "其他消息" } : null;
}

/** The edits the working copy amounts to: only what differs from the generated column. */
function editsOf(d: Ready, draft: Draft): WechatEdits {
  const entries: NonNullable<WechatEdits["entries"]> = {};
  for (const e of draft.items) {
    const one: { title?: string; body?: string; comment?: string; followUpNote?: string } = {};
    if (e.title.trim() && e.title !== e.generated.title) one.title = e.title;
    if (e.body !== (e.generated.body ?? "")) one.body = e.body;
    if (e.comment !== (e.generated.comment ?? "")) one.comment = e.comment;
    if (e.followUpNote !== (e.generated.followUpNote ?? "")) one.followUpNote = e.followUpNote;
    if (Object.keys(one).length) entries[e.key] = one;
  }
  const topicTitles = Object.fromEntries(draft.topics.flatMap((t, i) => (t.trim() && t !== d.article.topics[i]?.generated ? [[String(i), t]] : [])));
  const topicOf = Object.fromEntries(draft.items.flatMap((e) => (e.topic !== e.generated.topic ? [[e.key, e.topic ?? -1]] : [])));
  return {
    ...(draft.title.trim() ? { title: draft.title } : {}),
    ...(draft.digest.trim() ? { digest: draft.digest } : {}),
    theme: draft.theme,
    order: draft.items.map((e) => e.key),
    hidden: draft.items.filter((e) => e.hidden).map((e) => e.key),
    entries,
    topicTitles,
    topicOf,
  };
}

const edited = (e: Item) =>
  e.title !== e.generated.title || e.body !== (e.generated.body ?? "") || e.comment !== (e.generated.comment ?? "")
  || e.followUpNote !== (e.generated.followUpNote ?? "") || e.topic !== e.generated.topic;
const drawing = (i: Illustration | undefined) => i?.status === "queued" || i?.status === "drawing";
const writing = (v: Video | null) => v?.status === "queued" || v?.status === "writing";

/** A credit's site, as the article prints it. */
const creditHost = (page: string) => {
  try {
    return new URL(page).hostname.replace(/^www\./, "");
  } catch {
    return page;
  }
};

/** The entry's picture: found by the worker (the entry's reports, then the web), drawn from a description, or uploaded. */
function IllustrationPanel({ date, entry, picture, unavailable }: { date: string; entry: Item; picture: Illustration | undefined; unavailable: string | null }) {
  const { run, pending } = useAdminAction();
  const [prompt, setPrompt] = useState(picture?.prompt ?? "");
  const file = useRef<HTMLInputElement>(null);
  const busy = drawing(picture);
  const finding = busy && picture?.origin === "source";
  const found = !busy && (picture?.origin === "source" || picture?.origin === "web") && picture.url ? picture : null;
  const find = () => run("POST", `/api/admin/wechat/${date}/illustration`, { entry: entry.key, prompt, mode: "find" }, { label: "find", success: "开始找图，先看原文，再搜网页" });
  const draw = () => run("POST", `/api/admin/wechat/${date}/illustration`, { entry: entry.key, prompt, mode: "draw" }, { label: "draw", success: "已开始画，约 1–4 分钟" });
  const upload = async (f: File | undefined) => {
    if (!f) return;
    if (!/^image\/(png|jpeg|webp)$/.test(f.type)) return toast("只能上传 PNG、JPEG 或 WebP", "error");
    if (f.size > UPLOAD_MAX_BYTES) return toast("图片太大，请小于 7 MB", "error");
    await run("POST", `/api/admin/wechat/${date}/illustration/upload`, { entry: entry.key, image: await readDataUrl(f) }, { label: "upload", success: "已换上这张图" });
  };
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between text-[12.5px] text-ink-3">
        <span>配图 <span className="text-ink-4">· 印在这条标题下方</span></span>
        {picture?.url && (
          <button type="button" className="font-medium text-accent hover:underline" onClick={() => run("DELETE", `/api/admin/wechat/${date}/illustration`, { entry: entry.key }, { label: "remove", success: "已移除配图" })}>
            移除
          </button>
        )}
      </div>
      <div className="flex flex-wrap items-start gap-4">
        <div className="relative aspect-video w-full max-w-[320px] flex-[1_1_240px] overflow-hidden rounded-tile bg-bg-sunk">
          {picture?.url
            ? <img src={picture.url} alt={`${entry.title} 配图`} className="size-full object-cover" />
            : !busy && (
              <div className="flex size-full flex-col items-center justify-center gap-2 rounded-tile border-[1.5px] border-dashed border-line-strong bg-surface-2 text-[13px] text-ink-4">
                <Icon d={ICONS.image} size={22} />这一条还没有配图
              </div>
            )}
          {busy && (
            <div className="absolute inset-0 flex animate-pulse items-center justify-center bg-bg-sunk/85 text-[13px] font-medium text-ink-2">
              {finding ? "正在找图，搜网页约 1–3 分钟" : "正在画，约 1–4 分钟"}
            </div>
          )}
        </div>
        <div className="flex min-w-0 flex-[999_1_260px] flex-col gap-2">
          {found?.credit && (
            <p className="text-[12.5px] text-ink-3">
              {found.origin === "source" ? "来自原文" : "来自网络"} · <a href={found.credit} target="_blank" rel="noreferrer" className="text-accent hover:underline">{creditHost(found.credit)}</a>
              <span className="text-ink-4">（文中注明图源）</span>
            </p>
          )}
          {!busy && picture?.url && picture.origin === "drawn" && <p className="text-[12.5px] text-ink-3">AI 绘制<span className="text-ink-4">（文中注明“AI 绘制”{picture.prompt ? "和画面描述" : ""}）</span></p>}
          <label htmlFor={`p-${entry.key}`} className="text-[12.5px] text-ink-3">描述<span className="text-ink-4">（可留空：找图时当搜索提示，画图时当画面描述；留空按标题和正文）</span></label>
          <textarea id={`p-${entry.key}`} rows={2} maxLength={500} value={prompt} onChange={(ev) => setPrompt(ev.target.value)}
            placeholder={`例：${entry.title.slice(0, 16)}…的官方发布图`} className={`${FIELD} resize-y`} />
          <div className="flex flex-wrap items-center gap-2">
            <Button tone="primary" disabled={busy} busy={pending === "find"} onClick={find}>
              <Icon d={ICONS.image} size={15} />{found ? "换一张" : "找配图"}
            </Button>
            <Button disabled={!!unavailable || busy} busy={pending === "draw"} onClick={draw}>
              <Icon d={ICONS.spark} size={15} />{picture?.url && picture.origin === "drawn" ? "重画" : "AI 绘图"}
            </Button>
            <Button busy={pending === "upload"} onClick={() => file.current?.click()}>上传图片</Button>
            <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(ev) => { void upload(ev.target.files?.[0]); ev.target.value = ""; }} />
          </div>
          {picture?.status === "failed" && picture.error && <p className="text-[12.5px] leading-relaxed text-hot">{picture.origin === "drawn" ? `没画成：${picture.error}` : picture.error}</p>}
          {unavailable && <p className="text-[12px] text-ink-4">{unavailable}</p>}
        </div>
      </div>
    </div>
  );
}

function EntryRow({ d, topics, item, index, total, number, open, onToggle, move, setItem, drag }: {
  d: Ready; topics: string[]; item: Item; index: number; total: number; number: number; open: boolean; onToggle: () => void;
  move: (from: number, to: number) => void; setItem: (patch: Partial<Item>) => void;
  drag: { start: () => void; drop: () => void };
}) {
  const picture = d.illustrations[item.key];
  return (
    <li
      draggable={!open}
      onDragStart={drag.start}
      onDragOver={(ev) => ev.preventDefault()}
      onDrop={drag.drop}
      className={`rounded-tile border ${open ? "border-line-strong bg-raised shadow-sm" : "border-transparent hover:bg-surface-2"}`}
    >
      <div className="flex items-center">
        <span aria-hidden="true" title="拖动排序" className={`flex w-6 justify-center text-line-strong ${open ? "" : "cursor-grab"}`}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.6" /><circle cx="15" cy="6" r="1.6" /><circle cx="9" cy="12" r="1.6" /><circle cx="15" cy="12" r="1.6" /><circle cx="9" cy="18" r="1.6" /><circle cx="15" cy="18" r="1.6" /></svg>
        </span>
        <button type="button" aria-expanded={open} onClick={onToggle} className="flex min-w-0 flex-1 items-center gap-3 py-2.5 pr-2 text-left">
          <span className={`num w-7 shrink-0 text-right text-[15px] font-bold ${item.hidden ? "text-ink-4" : "text-accent"}`}>{item.hidden ? "—" : String(number).padStart(2, "0")}</span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className={`truncate text-[14.5px] font-semibold leading-snug ${item.hidden ? "text-ink-4 line-through decoration-line-strong" : "text-ink"}`}>{item.title}</span>
            <span className="flex min-w-0 items-center gap-2 text-[12.5px] text-ink-4">
              <span className="shrink-0">{item.section} · {item.sourceName}</span>
              {!item.hidden && (item.comment
                ? <span className="truncate text-amber-ink">「{item.comment}」</span>
                : <span className="shrink-0 text-hot">无点评</span>)}
            </span>
          </span>
          <span className="flex shrink-0 gap-1">
            {item.added && <Badge title={`日报不足 ${d.minimum} 条时按评分补充的条目`}>补充</Badge>}
            {edited(item) && <Badge tone="accent">已改</Badge>}
            {drawing(picture) ? <Badge tone="warn">画图中</Badge> : picture?.url && <Badge tone="info">配图</Badge>}
            {picture?.status === "failed" && <Badge tone="bad">配图失败</Badge>}
          </span>
        </button>
        <span className="flex shrink-0 gap-0.5 pr-1.5">
          <IconButton label="上移" disabled={index === 0} onClick={() => move(index, index - 1)}><Icon d={ICONS.up} size={15} /></IconButton>
          <IconButton label="下移" disabled={index === total - 1} onClick={() => move(index, index + 1)}><Icon d={ICONS.down} size={15} /></IconButton>
          <IconButton label={item.hidden ? "恢复发这一条" : "不发这一条"} onClick={() => setItem({ hidden: !item.hidden })}>
            <Icon d={item.hidden ? ICONS.eye : ICONS.eyeOff} />
          </IconButton>
        </span>
      </div>

      {open && !item.hidden && (
        <div className="flex flex-col gap-4 pb-5 pl-4 pr-4 sm:pl-[60px]">
          <div>
            <div className="mb-1.5 flex items-center justify-between text-[12.5px] text-ink-3">
              <label htmlFor={`t-${item.key}`}>标题</label>
              {edited(item) && (
                <button type="button" className="font-medium text-accent hover:underline"
                  onClick={() => setItem({
                    title: item.generated.title, body: item.generated.body ?? "", comment: item.generated.comment ?? "",
                    followUpNote: item.generated.followUpNote ?? "", topic: item.generated.topic,
                  })}>
                  恢复生成的版本
                </button>
              )}
            </div>
            <input id={`t-${item.key}`} value={item.title} onChange={(ev) => setItem({ title: ev.target.value })} className={`${FIELD} font-semibold`} />
          </div>
          {topics.length > 0 && (
            <div className="flex items-center gap-2">
              <label htmlFor={`g-${item.key}`} className="shrink-0 text-[12.5px] text-ink-3">主题</label>
              <select id={`g-${item.key}`} value={item.topic ?? -1} onChange={(ev) => setItem({ topic: Number(ev.target.value) < 0 ? null : Number(ev.target.value) })} className={`${FIELD} w-auto min-w-0 flex-1`}>
                {topics.map((t, k) => <option key={k} value={k}>{t || `主题 ${k + 1}`}</option>)}
                <option value={-1}>不归入主题</option>
              </select>
            </div>
          )}
          {item.followUp && (
            <div>
              <div className="mb-1.5 flex items-center justify-between text-[12.5px] text-ink-3">
                <label htmlFor={`f-${item.key}`}>跟进 {Number(item.followUp.slice(5, 7))} 月 {Number(item.followUp.slice(8, 10))} 日早报 · 这次新在哪</label>
                <span className="text-ink-4">留空则只标“跟进”</span>
              </div>
              <textarea id={`f-${item.key}`} rows={1} value={item.followUpNote} placeholder="（无跟进说明）" onChange={(ev) => setItem({ followUpNote: ev.target.value })}
                className={`${FIELD} resize-y [field-sizing:content]`} />
            </div>
          )}
          <div>
            <label htmlFor={`b-${item.key}`} className="mb-1.5 block text-[12.5px] text-ink-3">正文</label>
            <textarea id={`b-${item.key}`} rows={5} value={item.body} placeholder="（无正文）" onChange={(ev) => setItem({ body: ev.target.value })}
              className={`${FIELD} min-h-[120px] resize-y [field-sizing:content]`} />
          </div>
          <div className="rounded-tile bg-surface-2 p-3 ring-1 ring-line-soft">
            <div className="mb-1.5 flex items-center justify-between text-[12.5px]">
              <label htmlFor={`c-${item.key}`} className="font-semibold text-accent">{SITE.name} 点评</label>
              <span className="text-ink-4">留空则不显示</span>
            </div>
            <textarea id={`c-${item.key}`} rows={2} value={item.comment} placeholder="（无点评）" onChange={(ev) => setItem({ comment: ev.target.value })}
              className={`${FIELD} resize-y [field-sizing:content]`} />
          </div>
          <IllustrationPanel key={picture?.prompt ?? ""} date={d.date} entry={item} picture={picture} unavailable={d.drawingUnavailable} />
        </div>
      )}
    </li>
  );
}

/**
 * The article as the 公众号 shows it, scrolled to and marking the entry open on the left. The entries are
 * the sections of the list in the article's third section (after the deck and the at-a-glance list);
 * see newsletter/wechat.ts.
 */
function PhonePreview({ html, selected }: { html: string; selected: number | null }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const sections = [...(box.current?.querySelectorAll<HTMLElement>(":scope > section > section:nth-of-type(3) > section > section") ?? [])];
    sections.forEach((s, k) => {
      s.style.outline = k === selected ? "2px solid rgba(149,84,24,.45)" : "";
      s.style.outlineOffset = "6px";
      s.style.borderRadius = "4px";
    });
    const target = selected === null ? undefined : sections[selected];
    if (target && box.current) box.current.scrollTo({ top: target.offsetTop - box.current.offsetTop - 16, behavior: "smooth" });
  }, [html, selected]);
  // Our own markup: every report string in it is escaped on the server.
  return <div ref={box} className="relative mx-auto h-[min(72vh,760px)] max-w-[375px] overflow-y-auto rounded-[18px] bg-white px-4 py-5 shadow-[0_0_0_1px_var(--line),0_6px_24px_rgba(42,31,22,.08)]" dangerouslySetInnerHTML={{ __html: html }} />;
}

function CopyRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center gap-3 border-b border-line-soft px-3.5 py-2.5 last:border-0">
      <div className="w-14 shrink-0 text-[12.5px] text-ink-3">{label}</div>
      <div className="min-w-0 flex-1 truncate text-[13px] text-ink" title={value}>{value}</div>
      <Button size="sm" onClick={() => copyText(value).then(() => toast(`已复制${label}`, "ok"), () => toast("复制失败", "error"))}>复制</Button>
    </div>
  );
}

function PublishPanel({ d, stale, pictures }: { d: Ready; stale: boolean; pictures: number }) {
  const { push } = d;
  const ready = push.enabled && push.configured;
  const tone = !ready ? "bg-bg-sunk ring-line" : !push.pushedAt ? "bg-bg-sunk ring-line" : stale ? "bg-amber-soft ring-amber/30" : "bg-ok-soft ring-ok/25";
  return (
    <div className="flex flex-col gap-5 p-5">
      <div className={`rounded-tile p-4 ring-1 ${tone}`}>
        <div className="text-[14px] font-semibold text-ink">
          {!ready ? "推送没有打开" : !push.pushedAt ? "这一期还没推送" : stale ? "草稿箱不是最新的" : "草稿箱是最新的"}
        </div>
        <p className="mt-1 text-[13px] leading-relaxed text-ink-2">
          {!ready
            ? `${push.enabled ? "还没配置 AppID 和 AppSecret。" : "WECHAT_DRAFT_ENABLED 没有打开。"}配好之前，用「复制正文」和下面的填写项手动发。`
            : push.pushedAt
              ? <>上次推送 {new Date(push.pushedAt).toLocaleString("zh-CN", { hour12: false })}{push.pushedBy ? `（${push.pushedBy}）` : ""}。{stale ? "之后又改过，点右上角「更新草稿」同步。" : "再次推送会更新同一篇草稿。"}</>
              : "标题、摘要、正文、配图、封面和阅读原文会一起放进草稿箱，发表仍在公众号后台点。"}
        </p>
        {!ready && (
          <ol className="mt-2.5 list-decimal space-y-1 pl-5 text-[12.5px] leading-relaxed text-ink-2">
            <li>在公众号后台「设置与开发 → 开发接口管理」拿到 AppID 和 AppSecret。</li>
            <li>把服务器 IP <code className="num rounded bg-surface px-1">{SERVER_IP}</code> 加进同一页的「IP 白名单」。</li>
            <li>在运行 api 的服务器的 .env 里设 <code>WECHAT_APPID</code>、<code>WECHAT_APPSECRET</code> 和 <code>WECHAT_DRAFT_ENABLED=true</code>，重启 api。</li>
          </ol>
        )}
      </div>
      <div>
        <h3 className="mb-2 text-[13px] font-semibold text-ink-2">手动发布时逐项复制</h3>
        <div className="rounded-tile bg-raised ring-1 ring-line">
          <CopyRow label="标题" value={d.article.title} />
          <CopyRow label="摘要" value={d.article.digest} />
          <CopyRow label="阅读原文" value={d.article.readMoreUrl} />
        </div>
        {pictures > 0 && <p className="mt-2 text-[12px] leading-relaxed text-ink-4">「复制正文」不带配图：手动发时要在公众号编辑器里另外插入；推送会把配图一起传上去。</p>}
      </div>
      <div>
        <div className="mb-2 flex items-center justify-between text-[13px]">
          <h3 className="font-semibold text-ink-2">封面</h3>
          <a href={d.coverUrl} download={`AI早报-${d.date}.png`} className="font-medium text-accent hover:underline">下载 PNG</a>
        </div>
        <img src={d.coverUrl} alt="本期封面" width={1175} height={500} className="h-auto w-full rounded-[6px] ring-1 ring-line" />
      </div>
    </div>
  );
}

const ARCHETYPE_LABELS: Record<EpisodeArchetype, string> = {
  headline_deep_dive: "头条深拆",
  thematic_clash: "双题对撞",
  big_release_special: "大发布特辑",
};

const BEAT_TYPE_LABELS: Record<VisualBeatType, string> = {
  cold_open_hook: "开场钩子",
  hero_visual: "主视觉",
  kpi_metric: "核心数据",
  comparison_split: "对比拆解",
  source_evidence: "原图证据",
  editorial_insight: "锐评洞察",
  whats_next: "后续看点",
  rapid_card: "快讯焦点",
  egg_punchline: "彩蛋反差",
  closing_cta: "互动收尾",
};

const EMOTION_LABELS: Record<DeliveryEmotion, string> = {
  hook_punch: "炸场钩子",
  authoritative: "沉稳权威",
  analytical: "冷静拆解",
  urgent_brisk: "明快节奏",
  conversational: "同行聊天",
  deadpan_wry: "冷面幽默",
  sober_factual: "克制平实",
  warm_cta: "温暖收尾",
};

const SFX_LABELS: Record<SfxCue, string> = {
  none: "无音效",
  impact: "重音冲击",
  whoosh: "转场风声",
  data_pop: "数据弹出",
  rapid_tick: "快讯节拍",
  quote_chime: "洞察提示",
  egg_stamp: "彩蛋盖章",
  closing_chime: "片尾和弦",
};

const VISUAL_KIND_LABELS: Record<VisualIntentKind, string> = {
  broll_video: "动态 B-Roll",
  editorial_art: "AI 主视觉",
  source_screenshot: "信源原图",
  procedural: "数据信息图",
};

const FALLBACK_LABELS: Record<FallbackGraphic, string> = {
  stat_poster: "大字数据海报",
  versus_card: "对比卡片",
  entity_badge_matrix: "实体信号卡",
  quote_frame: "金句框",
};

const SECTION_LABELS: Record<StoryboardBeat["section"], string> = {
  hook: "开场",
  lead: "头条",
  co_lead: "对撞",
  rapid: "快讯",
  egg: "彩蛋",
  closing: "收尾",
};

const RISKY_TECH_RE = /\b(?:[A-Za-z][A-Za-z0-9]*(?:[._/:+-][A-Za-z0-9]+)+|\d+(?:\.\d+)?(?:GB|TB|MB|KB|%|ms|fps)|SQLite|OpenAI|YouTube|Freehand|Pangram|DeepSeek|Qwen|Claude)\b/g;

function estimateBeatDurations(beats: ReadonlyArray<StoryboardBeat>): Array<{ id: string; start: number; end: number; dur: number }> {
  const paceMul = { fast: 1.12, medium: 1, measured: 0.88 } as const;
  let cursor = 0;
  return beats.map((b, i) => {
    const pre = Math.max(i === 0 ? 0.15 : 0.12, (b.delivery.pauseBeforeMs ?? 200) / 1000);
    const post = Math.max(i === beats.length - 1 ? 1.2 : 0.22, (b.delivery.pauseAfterMs ?? 300) / 1000);
    const spoken = Math.max(1.8, chars(b.narrationDisplay.trim()) / (WECHAT_VIDEO_LIMITS.spokenCharsPerSecond * (paceMul[b.delivery.pace] ?? 1)));
    const start = cursor;
    const end = cursor + pre + spoken + post;
    cursor = end;
    return { id: b.id, start, end, dur: end - start };
  });
}

function fmtClock(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rem = s - m * 60;
  return `${String(m).padStart(2, "0")}:${rem < 10 ? "0" : ""}${rem.toFixed(1)}`;
}

type PreviewViewMode = "video" | "cover-9:16" | "cover-3:4" | "cover-6:7";

/** Live scaled 1080×1920 broadcast monitor driving the real HTML5/GSAP composition via iframe postMessage. */
function BroadcastMonitor({
  date,
  storyboard,
  visualStyle = storyboard.visualStyle ?? "editorial_plate",
  onVisualStyle,
  viewMode,
  onViewMode,
  safeOverlay,
  onSafeOverlay,
  width = 360,
  seekSignal,
}: {
  date: string;
  storyboard: WechatVideoStoryboard;
  visualStyle: VideoVisualStyle;
  onVisualStyle: (s: VideoVisualStyle) => void;
  viewMode: PreviewViewMode;
  onViewMode: (m: PreviewViewMode) => void;
  safeOverlay: boolean;
  onSafeOverlay: (v: boolean) => void;
  width?: number;
  seekSignal: { time: number; seq: number } | null;
}) {
  const me = (useRouteLoaderData("admin-layout") as { me: AdminMe } | undefined)?.me;
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [html, setHtml] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(storyboard.targetDurationSec || 60);
  const [activeBeatIdx, setActiveBeatIdx] = useState(0);
  const [rate, setRate] = useState<1 | 1.5>(1);
  const isCover = viewMode !== "video";
  const cropMode = viewMode === "cover-3:4" ? "3:4" : viewMode === "cover-6:7" ? "6:7" : "9:16";
  const scale = width / 1080;
  const height = Math.round(1920 * scale);
  const beatSpans = useMemo(() => estimateBeatDurations(storyboard.beats), [storyboard.beats]);

  const sendMsg = useCallback((payload: Record<string, unknown>) => {
    iframeRef.current?.contentWindow?.postMessage(payload, "*");
  }, []);

  // Debounced live HTML fetch from admin-only preview endpoint (zero LLM calls).
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const endpoint = isCover
          ? `/api/admin/wechat/${date}/video/cover-preview`
          : `/api/admin/wechat/${date}/video/preview`;
        const res = await fetch(endpoint, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", "x-csrf-token": me?.csrf ?? "" },
          body: JSON.stringify({ script: storyboard, showSafeOverlay: safeOverlay, cropMode, visualStyle }),
        });
        if (!res.ok) throw new Error(`预览生成失败 (${res.status})`);
        const ct = res.headers.get("content-type") ?? "";
        const nextHtml = ct.includes("application/json")
          ? String(((await res.json()) as { html?: string }).html ?? "")
          : await res.text();
        if (!cancelled) setHtml(nextHtml);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "预览加载失败");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 380);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [date, storyboard, isCover, visualStyle, me?.csrf]);

  // Forward overlay/crop toggles immediately without refetching HTML.
  useEffect(() => {
    if (isCover) sendMsg({ type: "setCropMode", cropMode });
    else sendMsg({ type: "setSafeOverlay", visible: safeOverlay });
  }, [isCover, cropMode, safeOverlay, sendMsg]);

  // Seek when user clicks a beat card in the editor.
  useEffect(() => {
    if (!seekSignal || isCover) return;
    setTime(seekSignal.time);
    setPlaying(false);
    sendMsg({ type: "seek", time: seekSignal.time });
  }, [seekSignal, isCover, sendMsg]);

  // Listen to live playhead telemetry from the iframe.
  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (ev.source !== iframeRef.current?.contentWindow) return;
      const msg = ev.data as { type?: string; time?: number; duration?: number; playing?: boolean; beatIndex?: number } | null;
      if (!msg || msg.type !== "hf-preview-time") return;
      if (typeof msg.time === "number") setTime(msg.time);
      if (typeof msg.duration === "number" && msg.duration > 0) setDuration(msg.duration);
      if (typeof msg.playing === "boolean") setPlaying(msg.playing);
      if (typeof msg.beatIndex === "number") setActiveBeatIdx(msg.beatIndex);
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);

  return (
    <div className="flex flex-col items-center gap-2.5">
      <Segmented<VideoVisualStyle>
        label="视觉风格"
        value={visualStyle}
        onChange={onVisualStyle}
        options={[
          {
            key: "editorial_plate",
            label: (
              <>
                <span aria-hidden="true" className="size-2 rounded-full bg-[#b8375a] ring-1 ring-[#1a1417]/15" />
                晨报画刊 · 邮件同源
              </>
            ),
          },
          {
            key: "obsidian",
            label: (
              <>
                <span aria-hidden="true" className="size-2 rounded-full bg-[#1a1512] ring-1 ring-[#ffd9a0]/60" />
                暗夜黑曜石
              </>
            ),
          },
        ]}
      />
      <Segmented<PreviewViewMode>
        label="预览模式"
        value={viewMode}
        onChange={onViewMode}
        options={[
          { key: "video", label: "视频" },
          { key: "cover-9:16", label: "封面 9:16" },
          { key: "cover-3:4", label: "3:4 流" },
          { key: "cover-6:7", label: "6:7 卡片" },
        ]}
      />

      <div
        className={`relative overflow-hidden rounded-sheet shadow-[0_0_0_1px_var(--line-strong),0_14px_40px_rgba(42,31,22,0.22)] ${
          visualStyle === "editorial_plate" ? "bg-[#f6eff1]" : "bg-[#0c0907]"
        }`}
        style={{ width, height }}
      >
        {html ? (
          <iframe
            ref={iframeRef}
            title="视频号实时预览"
            srcDoc={html}
            sandbox="allow-scripts"
            onLoad={() => {
              if (isCover) sendMsg({ type: "setCropMode", cropMode });
              else {
                sendMsg({ type: "setSafeOverlay", visible: safeOverlay });
                sendMsg({ type: "setRate", rate });
                if (time > 0.05) sendMsg({ type: "seek", time });
              }
            }}
            style={{
              width: 1080,
              height: 1920,
              border: 0,
              transform: `scale(${scale})`,
              transformOrigin: "top left",
              pointerEvents: "none",
            }}
          />
        ) : (
          <div className={`flex size-full items-center justify-center px-4 text-center text-[13px] ${visualStyle === "editorial_plate" ? "text-[#6c5860]" : "text-[#b8ad9b]"}`}>
            {error ?? "正在载入实时画面…"}
          </div>
        )}
        {loading && (
          <span className="absolute right-2.5 top-2.5 rounded-full bg-black/70 px-2.5 py-0.5 text-[11px] font-medium text-[#ffd9a0]">
            同步画面…
          </span>
        )}
      </div>

      {!isCover ? (
        <div className="w-full space-y-2.5 rounded-tile bg-raised p-3 ring-1 ring-line">
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              tone={playing ? "secondary" : "primary"}
              onClick={() => sendMsg({ type: playing ? "pause" : "play" })}
            >
              {playing ? "暂停" : "播放"}
            </Button>
            <input
              type="range"
              aria-label="预览进度"
              min={0}
              max={Math.max(1, duration)}
              step={0.1}
              value={Math.min(time, duration)}
              onChange={(ev) => {
                const next = Number(ev.target.value);
                setTime(next);
                sendMsg({ type: "seek", time: next });
              }}
              className="h-1.5 min-w-0 flex-1 accent-[var(--accent)]"
            />
            <span className="num shrink-0 text-[11.5px] text-ink-3">{fmtClock(time)} / {fmtClock(duration)}</span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink-2">
              <input
                type="checkbox"
                checked={safeOverlay}
                onChange={(ev) => onSafeOverlay(ev.target.checked)}
                className="accent-[var(--accent)]"
              />
              视频号控件遮罩（顶栏 / 右侧互动列 / 底栏）
            </label>
            <button
              type="button"
              onClick={() => {
                const next = rate === 1 ? 1.5 : 1;
                setRate(next);
                sendMsg({ type: "setRate", rate: next });
              }}
              className="num rounded bg-bg-sunk px-2 py-0.5 text-[11.5px] font-medium text-ink-2 hover:bg-bg-muted"
            >
              {rate}×
            </button>
          </div>
          <div className="flex flex-wrap gap-1">
            {storyboard.beats.map((b, idx) => {
              const span = beatSpans[idx];
              const active = idx === activeBeatIdx;
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => {
                    const target = (span?.start ?? 0) + 0.35;
                    setTime(target);
                    setActiveBeatIdx(idx);
                    sendMsg({ type: "seek", time: target });
                  }}
                  className={`rounded-mark px-2 py-0.5 text-[11.5px] font-medium transition-colors ${
                    active ? "bg-accent text-white" : "bg-bg-sunk text-ink-3 hover:text-ink"
                  }`}
                >
                  {idx + 1}. {SECTION_LABELS[b.section]}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <p className="w-full rounded-tile bg-bg-sunk px-3 py-2 text-[12px] leading-relaxed text-ink-3 ring-1 ring-line">
          {viewMode === "cover-3:4"
            ? "3:4 居中裁切（1080×1440，y=240..1680）：视频号主页网格与推荐流封面。"
            : viewMode === "cover-6:7"
              ? "6:7 居中裁切（1080×1260，y=330..1590）：转发到微信聊天与朋友圈卡片。"
              : "9:16 完整封面（1080×1920）：所有核心元素严格留在黄金安全区内。"}
        </p>
      )}
    </div>
  );
}

/** Expandable full-width 2-column Storyboard Studio modal (视频导演台). */
function StoryboardStudioModal({
  open,
  onClose,
  date,
  storyboard,
  setStoryboard,
  visualStyle,
  onVisualStyle,
  entries,
  dirty,
  busy,
  saving,
  onSave,
  viewMode,
  onViewMode,
  safeOverlay,
  onSafeOverlay,
  renderCmd,
}: {
  open: boolean;
  onClose: () => void;
  date: string;
  storyboard: WechatVideoStoryboard;
  setStoryboard: (next: WechatVideoStoryboard) => void;
  visualStyle: VideoVisualStyle;
  onVisualStyle: (s: VideoVisualStyle) => void;
  entries: Map<string, ColumnEntry>;
  dirty: boolean;
  busy: boolean;
  saving: boolean;
  onSave: () => void;
  viewMode: PreviewViewMode;
  onViewMode: (m: PreviewViewMode) => void;
  safeOverlay: boolean;
  onSafeOverlay: (v: boolean) => void;
  renderCmd: string;
}) {
  const [openBeatId, setOpenBeatId] = useState<string | null>(storyboard.beats[0]?.id ?? null);
  const [seekSignal, setSeekSignal] = useState<{ time: number; seq: number } | null>(null);
  const beatSpans = useMemo(() => estimateBeatDurations(storyboard.beats), [storyboard.beats]);
  const qr = storyboard.meta.qualityReport;

  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => { if (ev.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const updateBeat = (id: string, patch: Partial<StoryboardBeat>) => {
    setStoryboard({
      ...storyboard,
      beats: storyboard.beats.map((b) => (b.id === id ? { ...b, ...patch } : b)),
    });
  };

  const focusBeat = (idx: number, id: string) => {
    setOpenBeatId(openBeatId === id ? null : id);
    if (viewMode !== "video") onViewMode("video");
    const target = (beatSpans[idx]?.start ?? 0) + 0.45;
    setSeekSignal((prev) => ({ time: target, seq: (prev?.seq ?? 0) + 1 }));
  };

  const scoreTone = qr.overallScore >= 85 ? "ok" : qr.overallScore >= 70 ? "warn" : "bad";

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-ink/45 p-3 backdrop-blur-[3px] sm:p-5" role="dialog" aria-modal="true" aria-label="视频导演台">
      <div className="flex h-[92vh] w-full max-w-[1440px] flex-col overflow-hidden rounded-sheet bg-bg shadow-2xl ring-1 ring-line-strong">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-surface px-5 py-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <h2 className="text-[16px] font-semibold text-ink">视频导演台 · {date}</h2>
            <Badge tone="accent">{ARCHETYPE_LABELS[storyboard.archetype]}</Badge>
            <Badge tone={scoreTone}>质量分 {qr.overallScore}/100</Badge>
            <span className="num text-[12.5px] text-ink-3">{storyboard.beats.length} 拍 · 约 {Math.round(beatSpans.at(-1)?.end ?? storyboard.targetDurationSec)} 秒</span>
          </div>
          <div className="flex items-center gap-2">
            <Button tone="primary" size="sm" disabled={!dirty || busy} busy={saving} onClick={onSave}>
              {dirty ? "保存分镜" : "已保存"}
            </Button>
            <Button size="sm" onClick={onClose}>关闭</Button>
          </div>
        </header>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
          {/* Left Column: Structured Storyboard Editor */}
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
            {(qr.hardViolations.length > 0 || qr.warnings.length > 0) && (
              <div className={`rounded-tile p-3.5 text-[12.5px] ring-1 ${qr.hardViolations.length ? "bg-hot-soft text-hot ring-hot/25" : "bg-amber-soft text-amber-ink ring-amber/30"}`}>
                <div className="font-semibold">{qr.hardViolations.length ? "存在事实/规则硬违规（保存或重生成前请处理）" : "质检提示"}</div>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {qr.hardViolations.map((v, i) => <li key={`h-${i}`}>{v}</li>)}
                  {qr.warnings.map((w, i) => <li key={`w-${i}`}>{w}</li>)}
                </ul>
              </div>
            )}

            {/* Cover Editor */}
            <section
              className="rounded-panel bg-surface p-4 ring-1 ring-line"
              onFocus={() => { if (viewMode === "video") onViewMode("cover-3:4"); }}
            >
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <h3 className="text-[14px] font-semibold text-ink">封面黄金核心（同步适配 9:16 / 3:4 / 6:7）</h3>
                  <Badge tone="info">Cover</Badge>
                </div>
                <button
                  type="button"
                  onClick={() => onViewMode("cover-3:4")}
                  className="text-[12px] font-medium text-accent hover:underline"
                >
                  预览 3:4 裁切 →
                </button>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1 text-[12px] text-ink-3">
                  <span className="flex justify-between">封面钩子主标题<Counter value={storyboard.cover.hookHeadline} max={WECHAT_VIDEO_LIMITS.coverHeadlineMax} /></span>
                  <input
                    value={storyboard.cover.hookHeadline}
                    onChange={(ev) => setStoryboard({ ...storyboard, cover: { ...storyboard.cover, hookHeadline: ev.target.value } })}
                    className={`${FIELD} font-semibold`}
                  />
                </label>
                <label className="flex flex-col gap-1 text-[12px] text-ink-3">
                  高亮关键词（{visualStyle === "editorial_plate" ? "画刊强调色下划线" : "橙色强调"}）
                  <input
                    value={storyboard.cover.highlightWord ?? ""}
                    placeholder="从封面标题里选 2–6 字"
                    onChange={(ev) => setStoryboard({ ...storyboard, cover: { ...storyboard.cover, highlightWord: ev.target.value || undefined } })}
                    className={FIELD}
                  />
                </label>
                <label className="flex flex-col gap-1 text-[12px] text-ink-3">
                  角标标签
                  <input
                    value={storyboard.cover.eyebrow}
                    onChange={(ev) => setStoryboard({ ...storyboard, cover: { ...storyboard.cover, eyebrow: ev.target.value } })}
                    className={FIELD}
                  />
                </label>
                <label className="flex flex-col gap-1 text-[12px] text-ink-3">
                  底部导读条
                  <input
                    value={storyboard.cover.teaserStrip}
                    onChange={(ev) => setStoryboard({ ...storyboard, cover: { ...storyboard.cover, teaserStrip: ev.target.value } })}
                    className={FIELD}
                  />
                </label>
              </div>
              <label className="mt-3 flex flex-col gap-1 text-[12px] text-ink-3">
                封面 AI 美术提示词（英文，中心构图，不含文字）
                <textarea
                  rows={2}
                  value={storyboard.cover.artPrompt ?? ""}
                  onChange={(ev) => setStoryboard({ ...storyboard, cover: { ...storyboard.cover, artPrompt: ev.target.value || undefined } })}
                  className={`${FIELD} font-mono text-[12px]`}
                />
              </label>
            </section>

            {/* Beat-by-Beat Storyboard Cards */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between px-1">
                <h3 className="text-[14px] font-semibold text-ink">分镜时间轴（点选即跳转右侧画面）</h3>
                <span className="text-[12px] text-ink-4">主线：{storyboard.episodeThesis}</span>
              </div>
              {storyboard.beats.map((beat, idx) => {
                const isOpen = openBeatId === beat.id;
                const span = beatSpans[idx];
                const entry = beat.entryKey ? entries.get(beat.entryKey) : undefined;
                const riskyTokens = [...new Set(beat.narrationDisplay.match(RISKY_TECH_RE) ?? [])];
                return (
                  <div
                    key={beat.id}
                    className={`rounded-panel bg-surface ring-1 transition-shadow ${isOpen ? "ring-accent shadow-sm" : "ring-line"}`}
                  >
                    <button
                      type="button"
                      onClick={() => focusBeat(idx, beat.id)}
                      className="flex w-full items-center gap-2.5 px-4 py-3 text-left"
                    >
                      <span className="num flex size-6 shrink-0 items-center justify-center rounded-mark bg-accent-soft text-[12px] font-bold text-accent">
                        {idx + 1}
                      </span>
                      <Badge tone={beat.type === "egg_punchline" ? "warn" : beat.type === "cold_open_hook" ? "accent" : "info"}>
                        {BEAT_TYPE_LABELS[beat.type]}
                      </Badge>
                      <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold text-ink">
                        {beat.headline || beat.narrationDisplay}
                      </span>
                      <span className="hidden shrink-0 text-[11.5px] text-ink-4 sm:inline">
                        {EMOTION_LABELS[beat.delivery.emotion]} · {SFX_LABELS[beat.sfxCue]}
                      </span>
                      <span className="num shrink-0 text-[12px] text-ink-3">{(span?.dur ?? 4).toFixed(1)}s</span>
                    </button>

                    {isOpen && (
                      <div className="space-y-3 border-t border-line-soft px-4 pb-4 pt-3">
                        {entry && (
                          <div className="flex items-center justify-between text-[12px] text-ink-4">
                            <span className="truncate">关联条目：{entry.section} · {entry.title}</span>
                            {entry.hidden && <span className="shrink-0 font-semibold text-hot">条目已隐藏</span>}
                          </div>
                        )}
                        <div className="grid gap-2.5 sm:grid-cols-4">
                          <label className="flex flex-col gap-1 text-[11.5px] text-ink-3">
                            视觉模板
                            <select
                              value={beat.type}
                              onChange={(ev) => updateBeat(beat.id, { type: ev.target.value as VisualBeatType })}
                              className={FIELD}
                            >
                              {VISUAL_BEAT_TYPES.map((t) => <option key={t} value={t}>{BEAT_TYPE_LABELS[t]}</option>)}
                            </select>
                          </label>
                          <label className="flex flex-col gap-1 text-[11.5px] text-ink-3">
                            口播情绪
                            <select
                              value={beat.delivery.emotion}
                              onChange={(ev) => updateBeat(beat.id, { delivery: { ...beat.delivery, emotion: ev.target.value as DeliveryEmotion } })}
                              className={FIELD}
                            >
                              {DELIVERY_EMOTIONS.map((em) => <option key={em} value={em}>{EMOTION_LABELS[em]}</option>)}
                            </select>
                          </label>
                          <label className="flex flex-col gap-1 text-[11.5px] text-ink-3">
                            语速
                            <select
                              value={beat.delivery.pace}
                              onChange={(ev) => updateBeat(beat.id, { delivery: { ...beat.delivery, pace: ev.target.value as StoryboardBeat["delivery"]["pace"] } })}
                              className={FIELD}
                            >
                              <option value="fast">快节奏 (fast)</option>
                              <option value="medium">标准 (medium)</option>
                              <option value="measured">沉稳 (measured)</option>
                            </select>
                          </label>
                          <label className="flex flex-col gap-1 text-[11.5px] text-ink-3">
                            转场微音效
                            <select
                              value={beat.sfxCue}
                              onChange={(ev) => updateBeat(beat.id, { sfxCue: ev.target.value as SfxCue })}
                              className={FIELD}
                            >
                              {SFX_CUES.map((s) => <option key={s} value={s}>{SFX_LABELS[s]}</option>)}
                            </select>
                          </label>
                        </div>

                        <div className="grid gap-2.5 sm:grid-cols-2">
                          <label className="flex flex-col gap-1 text-[11.5px] text-ink-3">
                            画面标题（headline）
                            <input
                              value={beat.headline ?? ""}
                              onChange={(ev) => updateBeat(beat.id, { headline: ev.target.value || undefined })}
                              className={`${FIELD} font-semibold`}
                            />
                          </label>
                          <label className="flex flex-col gap-1 text-[11.5px] text-ink-3">
                            副标 / 锐评短签（subline）
                            <input
                              value={beat.subline ?? ""}
                              onChange={(ev) => updateBeat(beat.id, { subline: ev.target.value || undefined })}
                              className={FIELD}
                            />
                          </label>
                        </div>

                        <label className="flex flex-col gap-1 text-[11.5px] text-ink-3">
                          <span className="flex justify-between">
                            <span>字幕显示文案（narrationDisplay）</span>
                            <Counter value={beat.narrationDisplay} max={WECHAT_VIDEO_LIMITS.narrationMax} />
                          </span>
                          <textarea
                            rows={2}
                            value={beat.narrationDisplay}
                            onChange={(ev) => updateBeat(beat.id, { narrationDisplay: ev.target.value })}
                            className={`${FIELD} resize-y`}
                          />
                        </label>

                        <div className="grid gap-2.5 sm:grid-cols-2">
                          <label className="flex flex-col gap-1 text-[11.5px] text-ink-3">
                            <span>
                              TTS 发音改写（narrationSpoken）
                              {riskyTokens.length > 0 && <span className="ml-1 text-amber-ink">· 含 {riskyTokens.slice(0, 3).join("/")}</span>}
                            </span>
                            <input
                              value={beat.narrationSpoken}
                              onChange={(ev) => updateBeat(beat.id, { narrationSpoken: ev.target.value })}
                              className={FIELD}
                            />
                          </label>
                          <label className="flex flex-col gap-1 text-[11.5px] text-ink-3">
                            字幕高亮关键词（逗号分隔，最多 {WECHAT_VIDEO_LIMITS.maxKeywords} 个）
                            <input
                              value={beat.highlightKeywords.join("，")}
                              onChange={(ev) =>
                                updateBeat(beat.id, {
                                  highlightKeywords: ev.target.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean).slice(0, WECHAT_VIDEO_LIMITS.maxKeywords),
                                })
                              }
                              className={FIELD}
                            />
                          </label>
                        </div>

                        {/* Contextual Structured Visual Payload Editors */}
                        {beat.type === "kpi_metric" && (
                          <div className="grid gap-2 rounded-tile bg-surface-2 p-3 ring-1 ring-line-soft sm:grid-cols-4">
                            <label className="flex flex-col gap-1 text-[11.5px] text-ink-3">数值<input value={beat.metric?.value ?? ""} onChange={(ev) => updateBeat(beat.id, { metric: { label: beat.metric?.label ?? "", ...beat.metric, value: ev.target.value } })} className={FIELD} /></label>
                            <label className="flex flex-col gap-1 text-[11.5px] text-ink-3">单位<input value={beat.metric?.unit ?? ""} onChange={(ev) => updateBeat(beat.id, { metric: { value: beat.metric?.value ?? "", label: beat.metric?.label ?? "", ...beat.metric, unit: ev.target.value || undefined } })} className={FIELD} /></label>
                            <label className="flex flex-col gap-1 text-[11.5px] text-ink-3">指标说明<input value={beat.metric?.label ?? ""} onChange={(ev) => updateBeat(beat.id, { metric: { value: beat.metric?.value ?? "", ...beat.metric, label: ev.target.value } })} className={FIELD} /></label>
                            <label className="flex flex-col gap-1 text-[11.5px] text-ink-3">变化标签<input value={beat.metric?.delta ?? ""} onChange={(ev) => updateBeat(beat.id, { metric: { value: beat.metric?.value ?? "", label: beat.metric?.label ?? "", ...beat.metric, delta: ev.target.value || undefined } })} className={FIELD} /></label>
                          </div>
                        )}

                        {beat.type === "comparison_split" && (
                          <div className="grid gap-2 rounded-tile bg-surface-2 p-3 ring-1 ring-line-soft sm:grid-cols-2">
                            <label className="flex flex-col gap-1 text-[11.5px] text-ink-3">之前标签<input value={beat.comparison?.beforeLabel ?? "此前"} onChange={(ev) => updateBeat(beat.id, { comparison: { beforeText: "", afterLabel: "现在", afterText: "", ...beat.comparison, beforeLabel: ev.target.value } })} className={FIELD} /></label>
                            <label className="flex flex-col gap-1 text-[11.5px] text-ink-3">之前状态<input value={beat.comparison?.beforeText ?? ""} onChange={(ev) => updateBeat(beat.id, { comparison: { beforeLabel: "此前", afterLabel: "现在", afterText: "", ...beat.comparison, beforeText: ev.target.value } })} className={FIELD} /></label>
                            <label className="flex flex-col gap-1 text-[11.5px] text-ink-3">现在标签<input value={beat.comparison?.afterLabel ?? "现在"} onChange={(ev) => updateBeat(beat.id, { comparison: { beforeLabel: "此前", beforeText: "", afterText: "", ...beat.comparison, afterLabel: ev.target.value } })} className={FIELD} /></label>
                            <label className="flex flex-col gap-1 text-[11.5px] text-ink-3">现在变化<input value={beat.comparison?.afterText ?? ""} onChange={(ev) => updateBeat(beat.id, { comparison: { beforeLabel: "此前", beforeText: "", afterLabel: "现在", ...beat.comparison, afterText: ev.target.value } })} className={FIELD} /></label>
                          </div>
                        )}

                        {beat.type === "editorial_insight" && (
                          <div className="grid gap-2 rounded-tile bg-surface-2 p-3 ring-1 ring-line-soft sm:grid-cols-3">
                            <label className="flex flex-col gap-1 text-[11.5px] text-ink-3 sm:col-span-2">核心洞察金句<input value={beat.quote?.text ?? ""} onChange={(ev) => updateBeat(beat.id, { quote: { attribution: SITE.name, ...beat.quote, text: ev.target.value } })} className={FIELD} /></label>
                            <label className="flex flex-col gap-1 text-[11.5px] text-ink-3">署名 / 出处<input value={beat.quote?.attribution ?? SITE.name} onChange={(ev) => updateBeat(beat.id, { quote: { text: "", ...beat.quote, attribution: ev.target.value } })} className={FIELD} /></label>
                          </div>
                        )}

                        {beat.type === "whats_next" && (
                          <div className="grid gap-2 rounded-tile bg-surface-2 p-3 ring-1 ring-line-soft sm:grid-cols-3">
                            {Array.from({ length: WECHAT_VIDEO_LIMITS.maxBullets }, (_, j) => (
                              <input
                                key={j}
                                aria-label={`看点 ${j + 1}`}
                                placeholder={`后续看点 ${j + 1}`}
                                value={beat.bullets?.[j] ?? ""}
                                onChange={(ev) => {
                                  const next = Array.from({ length: WECHAT_VIDEO_LIMITS.maxBullets }, (_, k) => (k === j ? ev.target.value : beat.bullets?.[k] ?? "")).filter(Boolean);
                                  updateBeat(beat.id, { bullets: next });
                                }}
                                className={FIELD}
                              />
                            ))}
                          </div>
                        )}

                        {beat.type === "closing_cta" && (
                          <div className="grid gap-2 rounded-tile bg-surface-2 p-3 ring-1 ring-line-soft sm:grid-cols-2">
                            <label className="flex flex-col gap-1 text-[11.5px] text-ink-3 sm:col-span-2">
                              互动辩题（今日一问）
                              <input
                                value={beat.cta?.question ?? storyboard.publishing.debateQuestion}
                                onChange={(ev) => {
                                  const q = ev.target.value;
                                  setStoryboard({
                                    ...storyboard,
                                    publishing: { ...storyboard.publishing, debateQuestion: q },
                                    beats: storyboard.beats.map((x) => (x.id === beat.id ? { ...x, cta: { siteLabel: "e-acc.ai", footerNote: `AI 早报 · 每天 ${EDITION_TIMES.daily} 更新`, ...x.cta, question: q } } : x)),
                                  });
                                }}
                                className={FIELD}
                              />
                            </label>
                            <label className="flex flex-col gap-1 text-[11.5px] text-ink-3">
                              立场选项 A
                              <input
                                value={beat.cta?.options?.[0] ?? ""}
                                onChange={(ev) => updateBeat(beat.id, { cta: { question: beat.cta?.question ?? "", siteLabel: beat.cta?.siteLabel ?? "e-acc.ai", footerNote: beat.cta?.footerNote ?? "", ...beat.cta, options: [ev.target.value, beat.cta?.options?.[1] ?? ""] } })}
                                className={FIELD}
                              />
                            </label>
                            <label className="flex flex-col gap-1 text-[11.5px] text-ink-3">
                              立场选项 B
                              <input
                                value={beat.cta?.options?.[1] ?? ""}
                                onChange={(ev) => updateBeat(beat.id, { cta: { question: beat.cta?.question ?? "", siteLabel: beat.cta?.siteLabel ?? "e-acc.ai", footerNote: beat.cta?.footerNote ?? "", ...beat.cta, options: [beat.cta?.options?.[0] ?? "", ev.target.value] } })}
                                className={FIELD}
                              />
                            </label>
                          </div>
                        )}

                        <div className="grid gap-2.5 sm:grid-cols-3">
                          <label className="flex flex-col gap-1 text-[11.5px] text-ink-3">
                            素材类型
                            <select
                              value={beat.visualIntent.kind}
                              onChange={(ev) => updateBeat(beat.id, { visualIntent: { ...beat.visualIntent, kind: ev.target.value as VisualIntentKind } })}
                              className={FIELD}
                            >
                              {VISUAL_INTENT_KINDS.map((k) => <option key={k} value={k}>{VISUAL_KIND_LABELS[k]}</option>)}
                            </select>
                          </label>
                          <label className="flex flex-col gap-1 text-[11.5px] text-ink-3">
                            无图信息图兜底
                            <select
                              value={beat.visualIntent.fallbackGraphic}
                              onChange={(ev) => updateBeat(beat.id, { visualIntent: { ...beat.visualIntent, fallbackGraphic: ev.target.value as FallbackGraphic } })}
                              className={FIELD}
                            >
                              {FALLBACK_GRAPHICS.map((g) => <option key={g} value={g}>{FALLBACK_LABELS[g]}</option>)}
                            </select>
                          </label>
                          <label className="flex flex-col gap-1 text-[11.5px] text-ink-3">
                            GPU 画面提示词（英文）
                            <input
                              value={beat.visualIntent.prompt ?? ""}
                              onChange={(ev) => updateBeat(beat.id, { visualIntent: { ...beat.visualIntent, prompt: ev.target.value || undefined } })}
                              className={`${FIELD} font-mono text-[12px]`}
                            />
                          </label>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </section>

            {/* Publishing Copy */}
            <section className="space-y-3 rounded-panel bg-surface p-4 ring-1 ring-line">
              <h3 className="text-[14px] font-semibold text-ink">发布文案与置顶评论</h3>
              <label className="flex flex-col gap-1 text-[12px] text-ink-3">
                <span className="flex justify-between">
                  <span>视频号描述文案</span>
                  <button type="button" className="font-medium text-accent hover:underline" onClick={() => copyText(storyboard.publishing.caption).then(() => toast("已复制描述", "ok"), () => toast("复制失败", "error"))}>复制</button>
                </span>
                <textarea rows={4} value={storyboard.publishing.caption} onChange={(ev) => setStoryboard({ ...storyboard, publishing: { ...storyboard.publishing, caption: ev.target.value } })} className={`${FIELD} resize-y`} />
              </label>
              <label className="flex flex-col gap-1 text-[12px] text-ink-3">
                <span className="flex justify-between">
                  <span>置顶评论（含网页版引导与讨论问题）</span>
                  <button type="button" className="font-medium text-accent hover:underline" onClick={() => copyText(storyboard.publishing.pinnedComment).then(() => toast("已复制置顶评论", "ok"), () => toast("复制失败", "error"))}>复制</button>
                </span>
                <textarea rows={2} value={storyboard.publishing.pinnedComment} onChange={(ev) => setStoryboard({ ...storyboard, publishing: { ...storyboard.publishing, pinnedComment: ev.target.value } })} className={`${FIELD} resize-y`} />
              </label>
            </section>
          </div>

          {/* Right Column: Sticky Live 9:16 Broadcast Monitor */}
          <aside className="flex w-full shrink-0 flex-col gap-3 overflow-y-auto border-t border-line bg-surface/80 p-5 lg:w-[420px] lg:border-l lg:border-t-0">
            <BroadcastMonitor
              date={date}
              storyboard={storyboard}
              visualStyle={visualStyle}
              onVisualStyle={onVisualStyle}
              viewMode={viewMode}
              onViewMode={onViewMode}
              safeOverlay={safeOverlay}
              onSafeOverlay={onSafeOverlay}
              width={360}
              seekSignal={seekSignal}
            />
            <div className="rounded-tile bg-raised p-3 ring-1 ring-line">
              <div className="mb-1.5 flex items-center justify-between text-[12px] font-semibold text-ink-2">
                <span>一键渲染命令</span>
                <Button size="sm" onClick={() => copyText(renderCmd).then(() => toast("已复制渲染命令", "ok"), () => toast("复制失败", "error"))}>复制</Button>
              </div>
              <code className="block overflow-x-auto whitespace-nowrap rounded bg-bg-sunk px-2.5 py-1.5 text-[12px] text-ink">{renderCmd}</code>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}

/**
 * The 视频号 edition (v2 Storyboard Studio): AI-curated multi-beat storyboard with instant 60fps
 * in-browser preview, WeChat Channels safe-zone & 3:4/6:7 cover crop inspection, QualityReport
 * diagnostics, and one-click local/GPU render CLI commands.
 */
function VideoPanel({ d }: { d: Ready }) {
  const { run, pending } = useAdminAction();
  const { video } = d;
  const initial = video?.script && isStoryboardV2(video.script) ? video.script : null;
  const [storyboard, setStoryboard] = useState<WechatVideoStoryboard | null>(initial);
  const [visualStyle, setVisualStyle] = useState<VideoVisualStyle>(initial?.visualStyle ?? "editorial_plate");
  const [studioOpen, setStudioOpen] = useState(false);
  const [viewMode, setViewMode] = useState<PreviewViewMode>("video");
  const [safeOverlay, setSafeOverlay] = useState(true);
  const [backend, setBackend] = useState<"hybrid" | "ssh" | "colab">("hybrid");
  const [fps60, setFps60] = useState(false);

  const handleVisualStyle = useCallback((next: VideoVisualStyle) => {
    setVisualStyle(next);
    setStoryboard((prev) => (prev ? { ...prev, visualStyle: next } : prev));
  }, []);

  const busy = writing(video);
  const dirty = !!storyboard && JSON.stringify(storyboard) !== JSON.stringify(initial);
  const entries = useMemo(() => new Map(d.article.entries.map((e) => [e.key, e])), [d.article.entries]);
  const styleFlag = visualStyle === "editorial_plate" ? "editorial" : "obsidian";
  const command = `npm run wechat-video -- ${d.date} --backend ${backend} --style ${styleFlag}${fps60 ? " --fps 60" : ""}`;

  const ask = () => {
    if (video?.script && (dirty || video.editedBy) && !window.confirm("重新生成会换掉现在的分镜脚本（包括改过的地方），继续吗？")) return;
    void run("POST", `/api/admin/wechat/${d.date}/video`, {}, { label: "video", success: "已开始生成分镜与口播脚本，约半分钟" });
  };

  const save = () => {
    if (!storyboard) return;
    void run("PUT", `/api/admin/wechat/${d.date}/video`, { script: storyboard }, { label: "video-save", success: "已保存分镜并更新质检分数" });
  };

  const qr = storyboard?.meta.qualityReport;
  const beatSpans = useMemo(() => (storyboard ? estimateBeatDurations(storyboard.beats) : []), [storyboard]);
  const estSeconds = Math.round(beatSpans.at(-1)?.end ?? storyboard?.targetDurationSec ?? 0);
  const scoreTone = !qr ? "muted" : qr.overallScore >= 85 ? "ok" : qr.overallScore >= 70 ? "warn" : "bad";

  return (
    <div className="flex flex-col gap-4 p-5">
      <div className="rounded-tile bg-bg-sunk p-4 ring-1 ring-line">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[14px] font-semibold text-ink">
            {busy ? "正在编写多拍分镜脚本…" : storyboard ? `分镜已就绪 · ${storyboard.beats.length} 拍 · 约 ${estSeconds} 秒` : "视频号竖屏日报"}
          </div>
          {qr && <Badge tone={scoreTone}>质量 {qr.overallScore}/100</Badge>}
        </div>
        <p className="mt-1 text-[12.5px] leading-relaxed text-ink-2">
          {storyboard
            ? `${ARCHETYPE_LABELS[storyboard.archetype]}｜${storyboard.episodeThesis}`
            : "多阶段策展与分镜：0–3s 开场钩子 → 多拍头条深拆 → 独立聚焦快讯卡 → 可选彩蛋反差 → 互动辩题收尾；支持浏览器实时预览安全区与 3:4 封面裁切。"}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button tone={storyboard ? "secondary" : "primary"} disabled={!!d.videoUnavailable || busy} busy={pending === "video"} onClick={ask}>
            <Icon d={ICONS.spark} size={15} />{storyboard ? "重新生成" : "生成分镜脚本"}
          </Button>
          {storyboard && (
            <>
              <Button tone="primary" onClick={() => setStudioOpen(true)}>展开视频导演台</Button>
              {dirty && <Button tone="primary" disabled={busy} busy={pending === "video-save"} onClick={save}>保存</Button>}
            </>
          )}
        </div>
        {video?.status === "failed" && video.error && <p className="mt-2 text-[12.5px] leading-relaxed text-hot">生成失败：{video.error}</p>}
        {d.videoUnavailable && <p className="mt-2 text-[12px] text-ink-4">{d.videoUnavailable}</p>}
      </div>

      {storyboard && (
        <>
          {qr && (
            <div className="rounded-tile bg-raised p-3.5 ring-1 ring-line">
              <div className="grid grid-cols-5 gap-1.5 text-center text-[11px]">
                {[
                  ["钩子", qr.dimensions.hookStrength, 20],
                  ["洞察", qr.dimensions.insightDensity, 25],
                  ["口播", qr.dimensions.audioNaturalness, 20],
                  ["视觉", qr.dimensions.visualVariety, 15],
                  ["事实", qr.dimensions.factGrounding, 20],
                ].map(([label, score, max]) => (
                  <div key={String(label)} className="rounded-mark bg-bg-sunk py-1.5">
                    <div className="text-ink-4">{label}</div>
                    <div className="num font-bold text-ink">{score}/{max}</div>
                  </div>
                ))}
              </div>
              {(qr.hardViolations.length > 0 || qr.warnings.length > 0) && (
                <p className="mt-2 text-[12px] text-amber-ink">
                  {qr.hardViolations.length ? `⚠ ${qr.hardViolations.length} 条硬违规` : `提示：${qr.warnings[0]}`}
                  {" · "}点「展开视频导演台」查看并修改
                </p>
              )}
            </div>
          )}

          {/* Compact Live 9:16 Preview directly in the workbench sidebar */}
          <BroadcastMonitor
            date={d.date}
            storyboard={storyboard}
            visualStyle={visualStyle}
            onVisualStyle={handleVisualStyle}
            viewMode={viewMode}
            onViewMode={setViewMode}
            safeOverlay={safeOverlay}
            onSafeOverlay={setSafeOverlay}
            width={270}
            seekSignal={null}
          />

          {/* Quick Publishing Copy & Render CLI */}
          <div className="space-y-2.5 rounded-tile bg-raised p-3.5 ring-1 ring-line">
            <div className="flex items-center justify-between text-[12.5px]">
              <span className="font-semibold text-ink-2">封面主标题</span>
              <button type="button" className="font-medium text-accent hover:underline" onClick={() => setStudioOpen(true)}>编辑全部分镜</button>
            </div>
            <div className="text-[13.5px] font-semibold text-ink">{storyboard.cover.hookHeadline}</div>
            <div className="flex flex-wrap gap-2 pt-1">
              <Button size="sm" onClick={() => copyText(storyboard.publishing.caption).then(() => toast("已复制视频号描述", "ok"), () => toast("复制失败", "error"))}>
                <Icon d={ICONS.copy} size={13} />复制描述
              </Button>
              <Button size="sm" onClick={() => copyText(storyboard.publishing.pinnedComment).then(() => toast("已复制置顶评论", "ok"), () => toast("复制失败", "error"))}>
                <Icon d={ICONS.copy} size={13} />复制置顶评论
              </Button>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[12.5px] font-semibold text-ink-2">渲染命令</h3>
              <div className="flex items-center gap-2 text-[11.5px]">
                <Segmented<"hybrid" | "ssh" | "colab">
                  label="渲染后端"
                  value={backend}
                  onChange={setBackend}
                  options={[
                    { key: "hybrid", label: "Hybrid" },
                    { key: "ssh", label: "y15 4070" },
                    { key: "colab", label: "Colab" },
                  ]}
                />
                <label className="inline-flex cursor-pointer items-center gap-1 text-ink-3">
                  <input type="checkbox" checked={fps60} onChange={(ev) => setFps60(ev.target.checked)} className="accent-[var(--accent)]" />
                  60fps
                </label>
              </div>
            </div>
            <div className="flex items-center gap-2 rounded-tile bg-raised px-3 py-2 ring-1 ring-line">
              <code className="min-w-0 flex-1 truncate text-[12px] text-ink">{command}</code>
              <Button size="sm" onClick={() => copyText(command).then(() => toast("已复制命令", "ok"), () => toast("复制失败", "error"))}>复制</Button>
            </div>
            {dirty && <p className="text-[12px] text-amber-ink">有未保存的分镜改动，运行渲染命令前请先保存。</p>}
          </div>

          <StoryboardStudioModal
            open={studioOpen}
            onClose={() => setStudioOpen(false)}
            date={d.date}
            storyboard={storyboard}
            setStoryboard={setStoryboard}
            visualStyle={visualStyle}
            onVisualStyle={handleVisualStyle}
            entries={entries}
            dirty={dirty}
            busy={busy}
            saving={pending === "video-save"}
            onSave={save}
            viewMode={viewMode}
            onViewMode={setViewMode}
            safeOverlay={safeOverlay}
            onSafeOverlay={setSafeOverlay}
            renderCmd={command}
          />
        </>
      )}
    </div>
  );
}

type Filter = "all" | "edited" | "hidden";

function Workbench({ d, issues }: { d: Ready; issues: IssueRow[] }) {
  const { run, pending } = useAdminAction();
  const revalidator = useRevalidator();
  // A save revalidates the page, which hands out a new `run`; the effect must not save again for that.
  const runRef = useRef(run);
  runRef.current = run;
  const [draft, setDraft] = useState(() => draftOf(d));
  const [saving, setSaving] = useState<"idle" | "pending" | "saving" | "error">("idle");
  const revision = useRef(d.revision);
  const [saved, setSaved] = useState(d.revision);
  const queue = useRef(Promise.resolve());
  const dragged = useRef<number | null>(null);
  const first = useRef(true);
  const [open, setOpen] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [tab, setTab] = useState<"preview" | "publish" | "video">("preview");

  // Saves after a pause in typing, one save at a time, each on the revision the previous one returned.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setSaving("pending");
    const edits = editsOf(d, draft);
    const timer = setTimeout(() => {
      queue.current = queue.current.then(async () => {
        setSaving("saving");
        const res = await runRef.current<{ revision: number }>("PUT", `/api/admin/wechat/${d.date}`, { revision: revision.current, edits }, { label: "save" });
        if (res) {
          revision.current = res.revision;
          setSaved(res.revision);
        }
        setSaving(res ? "idle" : "error");
      });
    }, SAVE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [draft, d.date]);

  // While a picture is being drawn or the script written, the page asks again until it is there.
  const anyDrawing = Object.values(d.illustrations).some(drawing) || writing(d.video);
  useEffect(() => {
    if (!anyDrawing) return;
    const timer = setInterval(() => { if (revalidator.state === "idle") revalidator.revalidate(); }, DRAWING_POLL_MS);
    return () => clearInterval(timer);
  }, [anyDrawing, revalidator]);

  const set = (patch: Partial<Draft>) => setDraft((x) => ({ ...x, ...patch }));
  const setItem = (key: string, patch: Partial<Item>) =>
    setDraft((x) => {
      const items = x.items.map((e) => (e.key === key ? { ...e, ...patch } : e));
      return { ...x, items: "topic" in patch ? gather(items) : items };
    });
  // A topic's entries stay together: moving one past another topic's entries leaves it in its own.
  const move = (from: number, to: number) =>
    setDraft((x) => {
      if (to < 0 || to >= x.items.length || from === to) return x;
      const items = [...x.items];
      const [moved] = items.splice(from, 1);
      items.splice(to, 0, moved!);
      return { ...x, items: gather(items) };
    });
  const setTopic = (place: number, title: string) => setDraft((x) => ({ ...x, topics: x.topics.map((t, i) => (i === place ? title : t)) }));

  const shown = draft.items.filter((e) => !e.hidden);
  const counts = {
    shown: shown.length,
    commented: shown.filter((e) => e.comment.trim()).length,
    edited: draft.items.filter(edited).length,
    hidden: draft.items.length - shown.length,
    pictures: shown.filter((e) => d.illustrations[e.key]?.url).length,
  };
  const numbers = new Map(shown.map((e, k) => [e.key, k + 1]));
  const visibleRows = draft.items.map((e, i) => ({ e, i })).filter(({ e }) => filter === "all" || (filter === "edited" ? edited(e) : e.hidden));
  // The preview prints the saved issue; it marks the open entry once the order it shows is saved too.
  const selected = open && saving === "idle" ? (d.article.entries.filter((e) => !e.hidden).findIndex((e) => e.key === open)) : -1;

  const { push } = d;
  const pushReady = push.enabled && push.configured;
  const stale = !!push.pushedAt && (push.pushedRevision !== saved || push.imagesChanged);
  const status = { idle: "已自动保存", pending: "待保存…", saving: "保存中…", error: "保存失败" }[saving];

  const actions = (
    <>
      <span className={`mr-1 inline-flex items-center gap-1.5 text-[13px] ${saving === "error" ? "text-hot" : "text-ink-3"}`}>
        <span className={`size-[7px] rounded-full ${saving === "idle" ? "bg-ok" : saving === "error" ? "bg-hot" : "bg-amber"}`} />{status}
      </span>
      <Button
        disabled={saving !== "idle"}
        onClick={() => copyRich(d.article.html, d.article.text).then(() => toast("已复制正文，可以粘贴到公众号编辑器", "ok"), () => toast("浏览器不支持复制格式，已复制纯文本", "error"))}
      >
        <Icon d={ICONS.copy} size={15} />复制正文
      </Button>
      {pushReady && (
        <Button
          tone="primary"
          disabled={saving !== "idle"}
          busy={pending === "push"}
          onClick={async () => {
            const res = await run<{ action: string }>("POST", `/api/admin/wechat/${d.date}/draft`, {}, { label: "push" });
            if (res) toast(PUSHED[res.action] ?? "已推送", "ok");
          }}
        >
          {pending !== "push" && <Icon d={ICONS.send} size={15} />}{pending === "push" ? "推送中…" : push.pushedAt ? "更新草稿" : "推送到草稿箱"}
        </Button>
      )}
    </>
  );
  const banner = !pushReady
    ? <Banner tone="muted">推送草稿没有打开，现在只能手动发；怎么打开见「发布」一栏。</Banner>
    : stale
      ? <Banner tone="warn">草稿箱里是 {new Date(push.pushedAt!).toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit" })} 推送的版本，之后又改过，发表前记得「更新草稿」。</Banner>
      : null;

  return (
    <>
      <TopBar rows={issues} current={d.date} actions={actions} banner={banner} />
      <div className="mx-auto flex max-w-[1680px] flex-wrap items-start gap-6 px-4 pb-24 pt-5 sm:px-6 lg:px-8">
        <div className="flex min-w-0 flex-[999_1_600px] flex-col gap-5">
          <section aria-labelledby="meta-h" className="rounded-panel bg-surface p-5 ring-1 ring-line">
            <h2 id="meta-h" className="mb-4 text-[15px] font-semibold text-ink">文章信息</h2>
            <div className="flex flex-wrap gap-5">
              <div className="flex min-w-0 flex-[999_1_340px] flex-col gap-3.5">
                <div>
                  <div className="mb-1.5 flex items-center justify-between text-[12.5px] text-ink-3">
                    <label htmlFor="w-title">标题</label>
                    <Counter value={draft.title || d.article.defaults.title} max={d.limits.title} />
                  </div>
                  <input id="w-title" value={draft.title} placeholder={d.article.defaults.title} onChange={(ev) => set({ title: ev.target.value })} className={`${FIELD} font-semibold`} />
                </div>
                <div>
                  <div className="mb-1.5 flex items-center justify-between text-[12.5px] text-ink-3">
                    <label htmlFor="w-digest">摘要</label>
                    <Counter value={draft.digest || d.article.defaults.digest} max={d.limits.digest} />
                  </div>
                  <textarea id="w-digest" rows={3} value={draft.digest} placeholder={d.article.defaults.digest} onChange={(ev) => set({ digest: ev.target.value })} className={`${FIELD} resize-y`} />
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-[12.5px] text-ink-3">配色</span>
                  <Segmented label="配色" value={draft.theme} onChange={(theme) => set({ theme })} options={d.themes.map((t) => ({ key: t.key, label: t.label }))} />
                </div>
              </div>
              <div className="flex min-w-0 flex-[1_1_260px] flex-col gap-2">
                <div className="flex items-center justify-between text-[12.5px] text-ink-3">
                  <span>封面 <span className="text-ink-4">· 自动生成</span></span>
                  <a href={d.coverUrl} download={`AI早报-${d.date}.png`} className="font-medium text-accent hover:underline">下载 PNG</a>
                </div>
                <img src={d.coverUrl} alt="本期封面" width={1175} height={500} className="h-auto w-full rounded-[8px] ring-1 ring-line" />
                <span className="text-[12px] text-ink-4">左侧方块为 1:1 裁切区，随主题和第一条标题更新</span>
              </div>
            </div>
          </section>

          <section aria-labelledby="list-h" className="rounded-panel bg-surface px-3 pb-3 pt-4 ring-1 ring-line">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-2 pb-3">
              <h2 id="list-h" className="text-[15px] font-semibold text-ink">条目</h2>
              <span className="num text-[13px] text-ink-3">
                发 {counts.shown} 条 · 点评 {counts.commented} · 配图 {counts.pictures} · 已改 {counts.edited} · 隐藏 {counts.hidden}
              </span>
              {counts.shown > counts.pictures && (
                <Button busy={pending === "find-all"} onClick={() => run("POST", `/api/admin/wechat/${d.date}/illustrations/find`, {}, { label: "find-all", success: "开始给没配图的条目找图" })}>
                  <Icon d={ICONS.image} size={15} />没图的都找一张
                </Button>
              )}
              <div className="ml-auto">
                <Segmented<Filter> label="筛选" value={filter} onChange={setFilter} options={[{ key: "all", label: "全部" }, { key: "edited", label: "已改" }, { key: "hidden", label: "已隐藏" }]} />
              </div>
            </div>
            <ol className="flex flex-col gap-0.5">
              {visibleRows.map(({ e, i }) => (
                <Fragment key={e.key}>
                {filter === "all" && (() => {
                  const heading = headingAt(draft.items, draft.topics, i);
                  if (!heading) return null;
                  return heading.topic === null
                    ? <li className="mt-2 px-3 py-1.5 text-[12.5px] font-semibold text-ink-3">其他消息</li>
                    : (
                      <li className="mt-2 flex items-center gap-2 rounded-tile border-l-4 border-accent bg-surface-2 px-3 py-1.5">
                        <span className="shrink-0 text-[12px] text-ink-4">主题</span>
                        <input aria-label="主题标题" value={heading.title} maxLength={40} onChange={(ev) => setTopic(heading.topic!, ev.target.value)}
                          className="min-w-0 flex-1 bg-transparent text-[14.5px] font-semibold text-ink outline-none focus:underline" />
                        {heading.title !== d.article.topics[heading.topic]?.generated && (
                          <button type="button" className="shrink-0 text-[12px] font-medium text-accent hover:underline" onClick={() => setTopic(heading.topic!, d.article.topics[heading.topic!]!.generated)}>恢复</button>
                        )}
                      </li>
                    );
                })()}
                <EntryRow
                  topics={draft.topics} d={d} item={e} index={i} total={draft.items.length} number={numbers.get(e.key) ?? 0}
                  open={open === e.key}
                  onToggle={() => { setOpen(open === e.key ? null : e.key); setTab("preview"); }}
                  move={move} setItem={(patch) => setItem(e.key, patch)}
                  drag={{ start: () => { dragged.current = i; }, drop: () => { if (dragged.current !== null) move(dragged.current, i); dragged.current = null; } }}
                />
                </Fragment>
              ))}
            </ol>
            {!visibleRows.length && <p className="m-2 rounded-tile border border-dashed border-line-strong p-7 text-center text-[13.5px] text-ink-4">没有符合的条目</p>}
          </section>
        </div>

        <aside aria-label="预览与发布" className="min-w-0 max-w-full flex-[1_1_400px] rounded-panel bg-surface ring-1 ring-line lg:sticky lg:top-[88px] xl:max-w-[480px]">
          <div role="tablist" className="flex gap-5 border-b border-line px-5">
            {(["preview", "publish", "video"] as const).map((k) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                className={`-mb-px h-11 border-b-2 px-0.5 text-[14px] font-medium ${tab === k ? "border-accent text-ink" : "border-transparent text-ink-3 hover:text-ink"}`}>
                {{ preview: "手机预览", publish: "发布", video: "视频号" }[k]}
              </button>
            ))}
          </div>
          {tab === "preview" ? (
            <div className="flex flex-col gap-2.5 p-5">
              <div className="flex justify-between text-[12.5px] text-ink-4">
                <span>手机宽度 · 点左侧条目定位</span>
                <span className="num">日报 {d.article.counts.daily} · 补充 {d.article.counts.added} · 点评 {d.article.counts.commented}</span>
              </div>
              <PhonePreview html={d.article.html} selected={selected >= 0 ? selected : null} />
            </div>
          ) : tab === "publish" ? (
            <PublishPanel d={d} stale={stale} pictures={counts.pictures} />
          ) : (
            <VideoPanel key={`${d.video?.updatedAt ?? ""}`} d={d} />
          )}
        </aside>
      </div>
    </>
  );
}

export default function WechatAdmin({ loaderData: { issue: d, issues } }: Route.ComponentProps) {
  if (d.status === "ready") return <Workbench key={d.date} d={d} issues={issues} />;
  return (
    <>
      <TopBar rows={issues} current={d.date} />
      <div className="mx-auto max-w-[1680px] px-4 pb-24 pt-5 sm:px-6 lg:px-8">
        <Card><Empty>{UNAVAILABLE[d.status === "not_ready" ? d.reason : d.status] ?? "暂时无法导出。"}</Empty></Card>
      </div>
    </>
  );
}
