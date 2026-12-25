import { Link } from "../../lib/navigation";
import { useTranslate } from "../../lib/i18n";
import { useLocation, useRevalidator } from "react-router";
import { publicPath } from "../../lib/locale";
import { scrollBehavior } from "../../lib/motion";
import { tabBar, tabIsActive } from "./nav";
import { useChangelogDot } from "./changelog";
import { useScreen } from "./screens";
import { markBack } from "./transitions";
import { useAt, withAt } from "../../features/chrono/at";

/** Bottom tab bar of the mobile shell (up to 960px). Tapping the active root tab scrolls to top (or reloads at top). */
export function MobileTabBar({ changelogVersion }: { changelogVersion: string | null }) {
  const tx = useTranslate();
  const screen = useScreen();
  const { pathname } = useLocation();
  const revalidator = useRevalidator();
  const dot = useChangelogDot(changelogVersion);
  const at = useAt();
  if (screen.toolbar) return null;
  const tabs = tabBar();
  const currentPath = publicPath(pathname);
  const crowded = tabs.length >= 6;
  return (
    <nav
      aria-label={tx("底部导航")}
      data-crowded={crowded ? "true" : undefined}
      className="mobile-tab-bar fixed inset-x-0 bottom-0 z-40 pb-[var(--safe-bottom)] pl-[var(--safe-left)] pr-[var(--safe-right)] lg:hidden"
    >
      <div className="mx-auto grid h-[var(--tabbar-h)] max-w-[640px]" style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}>
        {tabs.map((t) => {
          const active = tabIsActive(t, pathname);
          const atRoot = currentPath === t.to;
          const Icon = t.icon;
          return (
            <Link
              key={t.to}
              to={withAt(t.to, at)}
              prefetch="intent"
              aria-current={active ? "page" : undefined}
              viewTransition={active && !atRoot}
              onClick={(event) => {
                if (!active || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                if (!atRoot) {
                  markBack();
                  return;
                }
                event.preventDefault();
                if (window.scrollY > 2) {
                  window.scrollTo({ top: 0, behavior: scrollBehavior() });
                } else if (revalidator.state === "idle") {
                  void revalidator.revalidate();
                }
              }}
              className={`mobile-tabbar-item relative flex min-w-0 select-none flex-col items-center justify-center gap-[3px] px-0.5 transition-[color,transform] duration-180 ease-[var(--spring-snappy)] active:scale-[0.92] ${active ? "font-semibold text-accent" : "text-ink-3 active:text-ink"}`}
            >
              {active && <span aria-hidden="true" className="mobile-tab-indicator absolute top-0 h-[2px] w-6 rounded-full bg-accent" />}
              <span aria-hidden="true" className={`relative transition-transform duration-200 ease-[var(--spring-snappy)] ${active ? "scale-[1.05]" : ""}`}>
                <Icon size={20} />
                {dot && t.changelog && <span className="absolute -right-1.5 -top-0.5 size-1.5 rounded-full bg-hot" aria-label={tx("有新的更新")} />}
              </span>
              <span>{tx(t.label)}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
