import { Link } from "../../lib/navigation";
import { LanguageSwitch } from "./LanguageSwitch";
import { Text, useTranslate } from "../../lib/i18n";
// The deck's top bar on every page: the wordmark, the reading sections, 更多 for the rest, then search,
// the language, the Kardashev pill (today's rating, from the chronicle's energy series) that opens the
// four-dimensional view, and 订阅. Dark in either theme; a page's Deck continues it below. Phones keep
// the wordmark, search and the pill, and move between sections with the bottom tab bar.
import { SITE } from "@aihot/site";
import { FEATURES } from "@aihot/industry/features";
import { useEffect, useRef } from "react";
import { useLocation } from "react-router";
import { Wordmark } from "@aihot/site/brand/Logo.tsx";
import { chronicleHref } from "../../features/chrono/TimeMachine";
import { useAt, withAt } from "../../features/chrono/at";
import { MORE_MENU, TOPNAV, moduleSections, tabIsActive, type NavItem } from "./nav";
import { webModules } from "../../site-modules";
import { useChangelogDot } from "./changelog";
import { recordEngagement } from "../../lib/engagement";
import { publicPath } from "../../lib/locale";
import { IconChevronDown, IconSearch } from "../icons";

/** 更多: a disclosure, so it works before hydration; it closes on navigation, Escape, and clicks outside. */
function MoreMenu({ dot }: { dot: boolean }) {
  const tx = useTranslate();
  const menu = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  const at = useAt();
  const currentPath = publicPath(pathname);
  useEffect(() => {
    if (menu.current) menu.current.open = false;
  }, [pathname]);
  useEffect(() => {
    const closeOutside = (e: PointerEvent) => {
      if (menu.current?.open && !menu.current.contains(e.target as Node)) menu.current.open = false;
    };
    const closeEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && menu.current?.open) {
        menu.current.open = false;
        summary.current?.focus();
      }
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeEscape);
    };
  }, []);
  // A module's own tools, when it has any (on the phone they sit on the 更多 page too).
  const tools: Array<Pick<NavItem, "to" | "label" | "note" | "changelog">> = webModules().flatMap((m) => m.tools ?? []).map((t) => ({ to: t.to, label: t.label }));
  const groups = [...MORE_MENU, ...(tools.length ? [{ title: "工具", items: tools }] : [])];
  const isItemActive = (to: string) => currentPath === to || currentPath.startsWith(`${to}/`);
  const sectionOwned = [...TOPNAV, ...moduleSections()].some((item) => tabIsActive(item, pathname));
  const moreActive = !sectionOwned && groups.some((g) => g.items.some((item) => isItemActive(item.to)));
  return (
    <details ref={menu} className="site-more">
      <summary ref={summary} className="site-nav-link" data-active={moreActive ? "true" : undefined}>
        <Text value="更多" />
        <IconChevronDown size={13} className="site-more-chevron" />
        {dot && <span className="site-nav-dot" aria-label={tx("有新的更新")} />}
      </summary>
      <div className="site-more-panel">
        {groups.map((group) => (
          <div key={group.title} className="site-more-group">
            <p className="site-more-title">{tx(group.title)}</p>
            <ul>
              {group.items.map((item) => (
                <li key={item.to}>
                  <Link
                    to={withAt(item.to, at)}
                    prefetch="intent"
                    aria-current={isItemActive(item.to) ? "page" : undefined}
                    onClick={item.to === "/subscribe" ? () => recordEngagement("subscribe_click") : undefined}
                    className="site-more-link"
                  >
                    <span className="site-more-label">
                      {tx(item.label)}
                      {dot && item.changelog && <span className="site-nav-dot" aria-label={tx("有新的更新")} />}
                    </span>
                    {item.note && <span className="site-more-note">{tx(item.note)}</span>}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </details>
  );
}

export function SiteNav({ changelogVersion, kardashev, christmas = false }: { changelogVersion: string | null; kardashev: number | null; christmas?: boolean }) {
  const tx = useTranslate();
  const { pathname } = useLocation();
  const at = useAt();
  const dot = useChangelogDot(changelogVersion);
  return (
    <div className="site-nav">
      <div className="site-nav-inner">
        <Link to={withAt("/", at)} className="site-nav-brand" aria-label={tx("{0} 首页", SITE.name)}>
          <Wordmark size={24} />
          {christmas && (
            <svg className="festive-brand-star" width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <path d="M8 0.5L9.45 5.45L14.5 4.5L10.55 8L14.5 11.5L9.45 10.55L8 15.5L6.55 10.55L1.5 11.5L5.45 8L1.5 4.5L6.55 5.45Z" />
            </svg>
          )}
        </Link>
        <nav aria-label={tx("主导航")} className="site-nav-links">
          {[...TOPNAV, ...moduleSections()].map((item) => (
            <Link
              key={item.to}
              to={withAt(item.to, at)}
              prefetch="intent"
              aria-current={tabIsActive(item, pathname) ? "page" : undefined}
              className="site-nav-link"
            >
              {tx(item.label)}
            </Link>
          ))}
          <MoreMenu dot={dot} />
        </nav>
        <div className="site-nav-actions">
          <Link to={withAt("/all?search=1", at)} prefetch="intent" className="site-nav-icon" aria-label={tx("搜索全部动态")} title={tx("搜索全部动态")}>
            <IconSearch size={18} />
          </Link>
          <LanguageSwitch compact />
          {FEATURES.timeMachine && kardashev !== null && (
            <Link to={chronicleHref(at)} className="site-nav-k" title={tx("卡尔达肖夫指数：人类一次能源功率换算，I 型文明为 1")}>
              <span className="site-nav-k-pill">
                <span className="site-nav-k-dot" aria-hidden="true" />K = {kardashev.toFixed(3)}
              </span>
            </Link>
          )}
          <Link to="/subscribe" prefetch="intent" onClick={() => recordEngagement("subscribe_click")} className="site-nav-subscribe"><Text value="订阅" /></Link>
        </div>
      </div>
    </div>
  );
}
