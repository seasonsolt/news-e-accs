import { publicPath } from "../../lib/locale";
import { Form, Link } from "../../lib/navigation";
import { Text, useTranslate } from "../../lib/i18n";
// Feed filters: the channel and category row, and search.
import { useEffect, useRef, useState } from "react";
import { useNavigation, useSearchParams } from "react-router";
import { CATEGORY_KEYS, CATEGORY_LABELS, CHANNEL_LABELS, type CategoryKey, type ChannelKey } from "@aihot/contracts/taxonomy";
import { IconClose, IconSearch } from "../../components/icons";
import { PillTabs } from "../../components/ui/Tabs";
import { useAt, withAt } from "../chrono/at";

/** Same page with some query parameters changed (paging state dropped). */
export function hrefWith(base: string, params: URLSearchParams, patch: Record<string, string | null>) {
  const sp = new URLSearchParams(params);
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === "") sp.delete(k);
    else sp.set(k, v);
  }
  sp.delete("page");
  sp.delete("cursor");
  const s = sp.toString();
  return s ? `${base}?${s}` : base;
}

/** The two feeds share their filters and historical day, but not search or paging state. */
export function FeedSwitch({ base, layoutId }: { base: "/" | "/all"; layoutId: string }) {
  const tx = useTranslate();
  const [params] = useSearchParams();
  const at = useAt();
  const keep = new URLSearchParams();
  for (const key of ["category", "channel", "tag"]) {
    const value = params.get(key);
    if (value) keep.set(key, value);
  }
  const items = [{ key: "/", label: tx("精选") }, { key: "/all", label: tx("全部") }]
    .map((item) => ({ ...item, to: withAt(hrefWith(item.key, keep, {}), at), prefetch: "intent" as const }));
  return <PillTabs items={items} active={base} layoutId={layoutId} label={tx("阅读")} className="shrink-0" />;
}

/**
 * The feed's one filter row (精选 and 全部动态 alike): 全部分类, 一手, then the categories. One choice at a
 * time: picking 一手 clears the category and picking a category clears 一手. Older 资讯 / X links
 * still filter; the row then shows 全部分类.
 */
export function CategoryTabs({ base, category, channel = "all", layoutId, size = "md", className = "" }: { base: string; category: CategoryKey | null; channel?: ChannelKey; layoutId: string; size?: "md" | "sm"; className?: string }) {
  const tx = useTranslate();
  const [params] = useSearchParams();
  const items = [
    { key: "all", label: tx("全部分类"), to: hrefWith(base, params, { category: null, channel: null }) },
    { key: "firstParty", label: CHANNEL_LABELS.firstParty, to: hrefWith(base, params, { category: null, channel: "firstParty" }) },
    ...CATEGORY_KEYS.map((k) => ({ key: k, label: CATEGORY_LABELS[k], to: hrefWith(base, params, { category: k, channel: null }) })),
  ].map((o) => ({ ...o, prefetch: "intent" as const }));
  const active = channel === "firstParty" ? "firstParty" : (category ?? "all");
  return <PillTabs items={items} active={active} layoutId={layoutId} label={tx("筛选")} size={size} className={className} />;
}

function useSlashFocus(ref: React.RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "/" && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || (e.target as HTMLElement)?.isContentEditable)) {
        e.preventDefault();
        ref.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ref]);
}

/**
 * Search field (GET /all?q=…). Desktop ("track"): at the end of the filter row as the same grey track,
 * at the height of md tabs, with a "/" hint. Phones ("bar"): full width with a separate 搜索 button.
 */
export function SearchField({ action = "/all", defaultValue = "", keep = {}, variant = "track", autoFocus = false }: { action?: string; defaultValue?: string; keep?: Record<string, string | null>; variant?: "track" | "bar"; autoFocus?: boolean }) {
  const tx = useTranslate();
  const [value, setValue] = useState(defaultValue);
  const navigation = useNavigation();
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => setValue(defaultValue), [defaultValue]);
  useSlashFocus(inputRef);
  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);
  const searching = navigation.state === "loading" && navigation.location && publicPath(navigation.location.pathname) === publicPath(action) && !!new URLSearchParams(navigation.location.search).get("q");
  const hidden = Object.entries(keep).map(([k, v]) => (v ? <input key={k} type="hidden" name={k} value={v} /> : null));

  if (variant === "bar") {
    return (
      <Form method="get" action={action} role="search" className="flex gap-2">
        {hidden}
        <label className="relative flex-1">
          <span className="sr-only"><Text value="搜索标题、摘要与正文" /></span>
          <IconSearch size={17} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-4" />
          <input
            ref={inputRef}
            name="q"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={tx("搜索全部动态")}
            maxLength={200}
            autoComplete="off"
            enterKeyHint="search"
            className={`h-11 w-full rounded-full border border-line-strong bg-surface pl-10 text-[16px] text-ink outline-none transition-[border-color,box-shadow] placeholder:text-ink-4 focus:border-accent focus:shadow-[0_0_0_3px_var(--accent-soft)] ${value ? "pr-11" : "pr-4"}`}
          />
          {value && (
            <button type="button" aria-label={tx("清空")} onClick={() => { setValue(""); inputRef.current?.focus(); }} className="absolute right-0 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-full text-ink-4 active:bg-bg-sunk">
              <IconClose size={16} />
            </button>
          )}
        </label>
        <button type="submit" className={`h-11 shrink-0 rounded-full bg-accent px-4 text-[14px] font-semibold text-accent-contrast shadow-[inset_0_1px_0_rgba(255,247,224,0.35),0_4px_12px_-4px_rgba(0,0,0,0.28)] transition-[background-color,transform] duration-150 ease-[var(--spring-snappy)] hover:bg-accent-ink active:scale-[0.97] ${searching ? "opacity-60" : ""}`}><Text value="搜索" /></button>
      </Form>
    );
  }

  return (
    <Form method="get" action={action} role="search" className="group relative w-full shrink-0 lg:w-64">
      {hidden}
      <label htmlFor="site-search" className="sr-only"><Text value="搜索标题、摘要与正文" /></label>
      <IconSearch size={16} className={`pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 transition-colors duration-150 ${searching ? "text-accent" : "text-ink-4 group-focus-within:text-accent"}`} />
      <input
        ref={inputRef}
        id="site-search"
        name="q"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={tx("搜索标题、摘要…")}
        maxLength={200}
        autoComplete="off"
        className="h-[42px] w-full rounded-full bg-bg-sunk pl-10 pr-10 text-[16px] text-ink shadow-[inset_0_1px_2px_rgba(0,0,0,0.03)] outline-none ring-1 ring-inset ring-line-soft transition-[background-color,box-shadow] duration-200 placeholder:text-ink-4 hover:ring-line-strong focus:bg-surface focus:shadow-[0_0_0_3px_var(--accent-soft)] focus:ring-accent dark:bg-bg-muted/65 dark:focus:bg-surface lg:text-[14px]"
      />
      {value ? (
        <button
          type="button"
          aria-label={tx("清空")}
          onClick={() => {
            setValue("");
            inputRef.current?.focus();
          }}
          className="absolute right-3 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-full text-ink-4 transition-[color,background-color,transform] duration-150 ease-[var(--spring-snappy)] hover:bg-bg-sunk hover:text-ink active:scale-90"
        >
          <IconClose size={13} />
        </button>
      ) : (
        <kbd className="mono pointer-events-none absolute right-3.5 top-1/2 hidden -translate-y-1/2 rounded-mark border border-line-strong/80 bg-surface px-1.5 text-[12px] leading-4 text-ink-4 shadow-[var(--shadow-card)] transition-opacity duration-150 group-focus-within:opacity-0 lg:block">/</kbd>
      )}
    </Form>
  );
}

/** Mobile home: the search icon at the end of the category row opens search on 全部动态. */
export function SearchIconLink() {
  const tx = useTranslate();
  return (
    <Link to="/all?search=1" aria-label={tx("搜索")} className="flex size-11 shrink-0 items-center justify-center rounded-full text-ink-3 transition-[color,background-color,transform] duration-150 ease-[var(--spring-snappy)] hover:bg-bg-sunk hover:text-ink active:scale-95">
      <IconSearch size={19} />
    </Link>
  );
}
