import { useEffect, useRef, useState } from "react";
import { Link } from "../../lib/navigation";
import { useLocale, useTranslate } from "../../lib/i18n";
import { useLocation, useNavigation, useRevalidator } from "react-router";
import { localePath, publicPath } from "../../lib/locale";
import { scrollBehavior } from "../../lib/motion";
import { cancelNavigationStart, notifyNavigationStart, scheduleIdleTabModulePreload, warmTabTarget } from "../../lib/tab-preload";
import { tabBar, tabIsActive } from "./nav";
import { useChangelogDot } from "./changelog";
import { useScreen } from "./screens";
import { markBack } from "./transitions";
import { useAt, withAt } from "../../features/chrono/at";

/** Bottom tab bar of the mobile shell (up to 960px). Tapping the active root tab scrolls to top (or reloads at top). */
export function MobileTabBar({ changelogVersion }: { changelogVersion: string | null }) {
  const tx = useTranslate();
  const locale = useLocale();
  const screen = useScreen();
  const { pathname } = useLocation();
  const navigation = useNavigation();
  const revalidator = useRevalidator();
  const dot = useChangelogDot(changelogVersion);
  const at = useAt();
  const [pressedTo, setPressedTo] = useState<string | null>(null);
  const clearPressedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const tabs = tabBar();
  const currentPath = publicPath(pathname);
  const pendingPath = navigation.state === "loading" && navigation.location ? navigation.location.pathname : null;
  const visualPath = pendingPath ?? pressedTo ?? pathname;

  useEffect(() => {
    setPressedTo(null);
    if (clearPressedTimer.current !== null) {
      clearTimeout(clearPressedTimer.current);
      clearPressedTimer.current = null;
    }
  }, [pathname]);

  useEffect(() => () => {
    if (clearPressedTimer.current !== null) clearTimeout(clearPressedTimer.current);
  }, []);

  // Preload sibling bottom-tab JS modules once idle on mobile (zero .data requests).
  const siblingTargets = tabs.filter((t) => !tabIsActive(t, pathname)).map((t) => localePath(withAt(t.to, at), locale)).join("|");
  useEffect(() => {
    if (screen.toolbar || !siblingTargets) return;
    return scheduleIdleTabModulePreload(siblingTargets.split("|"));
  }, [screen.toolbar, siblingTargets]);

  if (screen.toolbar) return null;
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
          const highlighted = tabIsActive(t, visualPath);
          const pending = highlighted && !active;
          const target = withAt(t.to, at);
          const localizedTarget = localePath(target, locale);
          const Icon = t.icon;
          return (
            <Link
              key={t.to}
              to={target}
              prefetch="none"
              aria-current={highlighted ? "page" : undefined}
              data-pending={pending ? "true" : undefined}
              viewTransition={active && !atRoot}
              onPointerDown={(event) => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                if (active && atRoot) return;
                setPressedTo(localizedTarget);
                notifyNavigationStart();
                warmTabTarget(localizedTarget);
                if (clearPressedTimer.current !== null) {
                  clearTimeout(clearPressedTimer.current);
                  clearPressedTimer.current = null;
                }
                const release = () => {
                  clearPressedTimer.current = setTimeout(() => {
                    clearPressedTimer.current = null;
                    setPressedTo(null);
                  }, 120);
                };
                window.addEventListener("pointerup", release, { once: true });
                window.addEventListener("pointercancel", release, { once: true });
              }}
              onPointerCancel={() => {
                setPressedTo(null);
                cancelNavigationStart();
              }}
              onClick={(event) => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                if (!active) {
                  setPressedTo(localizedTarget);
                  notifyNavigationStart();
                  return;
                }
                if (!atRoot) {
                  setPressedTo(localizedTarget);
                  notifyNavigationStart();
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
              className={`mobile-tabbar-item relative flex min-w-0 select-none flex-col items-center justify-center gap-[3px] px-0.5 transition-[color,transform] duration-180 ease-[var(--spring-snappy)] active:scale-[0.92] ${highlighted ? "font-semibold text-accent" : "text-ink-3 active:text-ink"}`}
            >
              {highlighted && <span aria-hidden="true" className="mobile-tab-indicator absolute top-0 h-[2px] w-6 rounded-full bg-accent" />}
              <span aria-hidden="true" className={`relative transition-transform duration-200 ease-[var(--spring-snappy)] ${highlighted ? "scale-[1.05]" : ""}`}>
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
