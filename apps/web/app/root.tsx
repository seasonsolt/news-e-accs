import { trackDistribution } from "./lib/distribution";
import { reportView, trackVisibleTime } from "./lib/readership";
import { Link } from "./lib/navigation";
import { requestLocale, localePath, htmlLanguage, type Locale } from "./lib/locale";
import { Text, translate, useLocale, useTranslate } from "./lib/i18n";
import { titled } from "./lib/seo";
import { resolveRedirect } from "@aihot/contracts/http-policy";
import { data, redirect } from "react-router";
import { SITE } from "@aihot/site";
import { FEATURES } from "@aihot/industry/features";
import type { TimeMachineBounds } from "@aihot/contracts/chronicle";
import { beijingDate } from "@aihot/contracts/time";
import { isRouteErrorResponse, Links, Meta, Outlet, Scripts, ScrollRestoration, useLoaderData, useLocation, useNavigation, useRouteError, useRouteLoaderData, type ShouldRevalidateFunction } from "react-router";
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import type { Route } from "./+types/root";
import "./app.css";
import { SiteNav } from "./components/shell/SiteNav";
import { SiteFooter } from "./components/shell/SiteFooter";
import { MobileTabBar } from "./components/shell/MobileTabBar";
import { PullToRefresh } from "./components/shell/PullToRefresh";
import { isNightPage } from "./components/shell/nav";
import { BackToTop, NavigationProgress } from "./components/shell/Chrome";
import { useScreen } from "./components/shell/screens";
import { usePageTransition } from "./components/shell/transitions";
import { LanguageHint } from "./components/shell/LanguageHint";
import { FirstStarHint } from "./components/shell/FirstStarHint";
import { buttonClass } from "./components/ui/Controls";
import { Deck, DECK_BLEED_SCRIPT } from "./components/shell/Deck";
import { applyTheme, getThemePreference, rememberPage, noteExistingStars, resolvedTheme, APPEARANCE_BOOT_SCRIPT, MOTION_BOOT_SCRIPT, THEME_COLOR, useAppearanceSync, useThemePreference } from "./lib/local-state";
import { isChristmasDay } from "./lib/season";
import { apiGet } from "./lib/api.server";
import { useHydratedFlag } from "./lib/hydration";
import { setRouterNavigating } from "./lib/tab-preload";
import { webModules } from "./site-modules";
import { TimeBar } from "./features/chrono/TimeMachine";

const LazyNotFoundBoard = lazy(() => import("./features/motion/NotFoundBoard").then((m) => ({ default: m.NotFoundBoard })));

function StaticNotFoundBoard() {
  const tx = useTranslate();
  return (
    <button
      type="button"
      aria-label={tx("翻动 404 状态牌")}
      className="not-found-board mono relative rounded-control border border-amber/60 px-3 py-2 text-[24px] font-semibold leading-none tracking-[0.18em] text-ink"
    >
      <span className="relative inline-block">
        404
        <span aria-hidden="true" />
        <span aria-hidden="true" />
      </span>
    </button>
  );
}

export const links: Route.LinksFunction = () => [
  { rel: "icon", href: "/favicon.ico", sizes: "any" },
  { rel: "icon", type: "image/png", href: "/icon.png" },
  { rel: "apple-touch-icon", href: "/apple-icon.png" },
  { rel: "manifest", href: "/manifest.webmanifest" },
  // The display face (app.css) sets the hero and deck titles on nearly every page; found only through the stylesheet it
  // arrived after first paint, and the swap re-wrapped the phone deck's lead. Font preloads need crossorigin even same-origin.
  { rel: "preload", href: "/media/fonts/InstrumentSerif-Italic.woff2", as: "font", type: "font/woff2", crossOrigin: "anonymous" },
  { rel: "preload", href: "/media/fonts/BigShouldersDisplay-800-numerals.woff2", as: "font", type: "font/woff2", crossOrigin: "anonymous" },
];

interface SiteMeta {
  locale: Locale;
  changelogVersion: string | null;
  /** Where the site's own record begins, for the time machine (null when it is off or unreadable). */
  timeBounds: TimeMachineBounds | null;
  /** Current Beijing calendar date (YYYY-MM-DD) for seasonal edition accents without hydration skew. */
  today: string;
  /** The release rendering this document: once a newer one is deployed, a render error reloads the page (entry.client). */
  release: string | null;
}

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  // Router must encode redirects for .data navigation; HTTP redirects cannot carry route data.
  const rawPath = url.pathname.replace(/\.data$/, "");
  const path = rawPath.replace(/^\/zh(?=\/|$)/, "") || "/";
  const decision = resolveRedirect(path, url.search);
  if (decision) {
    if (decision.location) throw redirect(localePath(decision.location, requestLocale(request)), { status: decision.status, headers: decision.headers });
    throw data({ message: "not_found" }, { status: decision.status, headers: decision.headers });
  }
  const [meta, timeBounds] = await Promise.all([
    apiGet<{ changelogVersion: string | null }>("/api/site/meta", {
      request,
      headers: Object.assign({}, ...webModules().map((m) => m.root?.documentHeaders?.(request) ?? {})),
      signal: request.signal,
    }).catch(() => ({ changelogVersion: null })),
    FEATURES.timeMachine ? apiGet<TimeMachineBounds>("/api/site/chronicle/bounds", { request, signal: request.signal }).catch(() => null) : null,
  ]);
  return { locale: requestLocale(request), changelogVersion: meta.changelogVersion, timeBounds, today: timeBounds?.today ?? beijingDate(Date.now()), release: process.env.AIHOT_RELEASE ?? null } satisfies SiteMeta;
}

export const shouldRevalidate: ShouldRevalidateFunction = ({ currentUrl, nextUrl }) => requestLocale(new Request(currentUrl)) !== requestLocale(new Request(nextUrl));

export function Layout({ children }: { children: React.ReactNode }) {
  const locale = useLocale();
  const site = useRouteLoaderData<typeof loader>("root");
  const [documentRelease] = useState(site?.release ?? null);
  return (
    <html lang={htmlLanguage(locale)} data-theme="light" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        {documentRelease && <meta name="aihot-release" content={documentRelease} />}
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="theme-color" content={THEME_COLOR.light} />
        <meta name="apple-mobile-web-app-title" content={SITE.name} />
        <script dangerouslySetInnerHTML={{ __html: APPEARANCE_BOOT_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: MOTION_BOOT_SCRIPT }} />
        {webModules().map((m) => m.root?.bootScript && <script key={m.name} dangerouslySetInnerHTML={{ __html: m.root.bootScript }} />)}
        <Meta />
        <Links />
        <link rel="alternate" type="application/rss+xml" title={`${SITE.name} — ${locale === "en" ? "Picks" : "精选"}`} href={`/feed/v2${locale === "zh" ? "/zh" : ""}/picks.xml`} />
      </head>
      <body>
        <script dangerouslySetInnerHTML={{ __html: DECK_BLEED_SCRIPT }} />
        {children}
        <ScrollRestoration getKey={(location) => location.key} />
        <Scripts />
      </body>
    </html>
  );
}

/** Only a page nobody matched falls back to this; every page names itself. */
export function meta({ error, loaderData }: Route.MetaArgs) {
  if (!error) return [];
  const status = isRouteErrorResponse(error) ? error.status : 500;
  const title = status === 410 ? "内容已下线" : status === 404 ? "页面不存在" : "暂时无法加载";
  return [{ title: titled(translate(loaderData?.locale ?? "en", title)) }, { name: "robots", content: "noindex" }];
}

/** The deck's top bar, the page (or an error), the footer and the phone tab bar. */
function SiteShell({ changelogVersion, timeBounds, today, children }: { changelogVersion: string | null; timeBounds: TimeMachineBounds | null; today: string; children: ReactNode }) {
  const navigation = useNavigation();
  const location = useLocation();
  useEffect(() => {
    setRouterNavigating(navigation.state === "loading");
  }, [navigation.state]);
  const night = isNightPage(location);
  const at = new URLSearchParams(location.search).get("at");
  const christmas = isChristmasDay(at ?? today);
  return (
    <div id="site-shell-frame" data-season={christmas ? "christmas" : undefined} className="relative flex min-h-dvh flex-col">
      <NavigationProgress active={navigation.state === "loading"} />
      {christmas && <div className="festive-snow" aria-hidden="true" />}
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-control focus:bg-surface focus:px-3 focus:py-2"><Text value="跳到正文" /></a>
      <SiteNav changelogVersion={changelogVersion} kardashev={timeBounds?.kardashev ?? null} christmas={christmas} />
      <PullToRefresh />
      {/* One centred column (640px on phones, the list width on desktop), 16px below the top bar; a
          page's Deck spans the window from inside it and takes up those 16px to sit flush.
          SiteFooter below owns bottom tab-bar clearance on mobile so there is no double padding. */}
      <main id="main" data-theme={night ? "dark" : undefined} className={`min-w-0 flex-1 overflow-x-clip pb-8 lg:pb-12 ${night ? "night-page" : ""}`}>
        <div className="mx-auto w-full max-w-[640px] pl-[var(--gutter-l)] pr-[var(--gutter-r)] pt-4 lg:max-w-[var(--page-max-wide)] lg:px-8">
          <TimeBar bounds={timeBounds} />
          {webModules().map((m) => m.root?.Top && <m.root.Top key={m.name} />)}
          {children}
        </div>
      </main>
      <SiteFooter christmas={christmas} />
      <MobileTabBar changelogVersion={changelogVersion} />
      <BackToTop />
      <LanguageHint />
      <FirstStarHint />
    </div>
  );
}

export default function App() {
  const meta = useLoaderData<typeof loader>();
  useHydratedFlag();
  useAppearanceSync();
  usePageTransition();
  const themePref = useThemePreference();
  const location = useLocation();
  const { pathname, search } = location;
  const night = isNightPage(location);
  const { bare } = useScreen();
  const countedPath = useRef<string | null>(null);
  // Keep browser status-bar chrome seamless on night pages even when the reader is in light mode.
  useEffect(() => {
    if (pathname === "/admin" || pathname.startsWith("/admin/")) return;
    if (night) {
      for (const tag of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) tag.content = THEME_COLOR.dark;
      return;
    }
    applyTheme(resolvedTheme(getThemePreference()));
  }, [night, themePref, pathname]);
  useEffect(() => rememberPage(pathname + search), [pathname, search]);
  useEffect(() => { noteExistingStars(); }, []);
  useEffect(() => {
    if (pathname === "/admin" || pathname.startsWith("/admin/") || countedPath.current === pathname) return;
    // Only the document's first view is a full load; the server tells crawlers by their many full loads.
    const nav = countedPath.current !== null;
    countedPath.current = pathname;
    reportView(pathname, nav, search);
  }, [pathname]);
  useEffect(() => {
    if (pathname === "/admin" || pathname.startsWith("/admin/")) return;
    return trackVisibleTime(pathname);
  }, [pathname]);
  // Counted per page, like page views: filters or ?at= changing the query on the same page are not a new visit.
  const via = new URLSearchParams(search).get("via");
  useEffect(() => {
    if (pathname === "/admin" || pathname.startsWith("/admin/")) return;
    return trackDistribution(via);
  }, [pathname, via]);
  // iOS Safari only shows :active (pressed) styles once the document listens for touches.
  useEffect(() => {
    const noop = () => {};
    document.addEventListener("touchstart", noop, { passive: true });
    return () => document.removeEventListener("touchstart", noop);
  }, []);
  // The admin has its own chrome, and so does a page that fills the window.
  if (pathname === "/admin" || pathname.startsWith("/admin/") || bare) return <Outlet />;
  return (
    <>
      <SiteShell changelogVersion={meta.changelogVersion} timeBounds={meta.timeBounds} today={meta.today}>
        <Outlet />
      </SiteShell>
      {webModules().map((m) => m.root?.Bottom && <m.root.Bottom key={m.name} />)}
    </>
  );
}

export function ErrorBoundary() {
  useAppearanceSync();
  const tx = useTranslate();
  const error = useRouteError();
  const site = useRouteLoaderData<typeof loader>("root");
  const { pathname, search, hash } = useLocation();
  const status = isRouteErrorResponse(error) ? error.status : 500;
  const notFound = status === 404;
  const gone = status === 410;
  const unavailable = notFound || gone;
  const title = gone ? tx("内容已下线") : notFound ? tx("这里没有内容") : tx("暂时无法加载");
  const description = gone ? tx("这条事件页已撤下或不再公开。") : notFound ? tx("你访问的页面不存在，或内容已不再公开。") : tx("页面暂时无法显示，请重新加载后再试。");
  const reload = pathname + search + hash;
  // Admin errors stay inside the admin's own chrome.
  if (pathname === "/admin" || pathname.startsWith("/admin/")) return (
    <div className="flex min-h-[70vh] flex-col items-center justify-center gap-2 px-2 py-16 text-center">
      <p className="mono text-[12px] text-ink-4">{status}</p>
      <h1 className="text-[20px] font-bold text-ink">{title}</h1>
      <p className="text-[14px] text-ink-3">{description}</p>
      <a href={reload} className={`mt-4 ${buttonClass("primary")}`}><Text value="重新加载" /></a>
    </div>
  );
  return (
    <SiteShell changelogVersion={site?.changelogVersion ?? null} timeBounds={site?.timeBounds ?? null} today={site?.today ?? ""}>
      <Deck label={title} kicker={notFound ? undefined : status} title={title} description={description} aside={notFound && <Suspense fallback={<StaticNotFoundBoard />}><LazyNotFoundBoard /></Suspense>}>
        <div className="flex flex-wrap gap-2.5">
          {!unavailable && <a href={reload} className="deck-button is-primary"><Text value="重新加载" /></a>}
          <Link reloadDocument to="/" className={`deck-button ${unavailable ? "is-primary" : ""}`}><Text value="回到精选" /></Link>
          <Link reloadDocument to="/all" className="deck-button"><Text value="浏览全部动态" /></Link>
        </div>
      </Deck>
      {notFound && <p data-telegraph-caption="" className="mt-8 text-[14px] text-ink-3"><Text value="电报未送达 · 线路上没有这一页" /></p>}
    </SiteShell>
  );
}
