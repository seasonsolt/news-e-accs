// Mobile bottom-tab preload and navigation-activity coordination:
// - Shares navigation-in-flight state so heavy background canvases (HomeField) pause/cancel
//   immediately on tap rather than competing for CPU/GPU/4G bandwidth during a route switch.
// - Preloads immutable sibling tab JS modules (<link rel="modulepreload">) once idle on mobile
//   without issuing any speculative .data requests.
// - On an intentional bottom-tab pointerdown, ensures the target route's JS modules are preloaded
//   and primes a single deduped .data fetch in page-reuse so click adopts the in-flight promise.
import { primeRouteData } from "./page-reuse";

interface ManifestRoute {
  id: string;
  parentId?: string;
  path?: string;
  index?: boolean;
  hasLoader?: boolean;
  hasClientLoader?: boolean;
  module: string;
  imports?: string[];
}

interface RouterManifest {
  routes?: Record<string, ManifestRoute>;
}

const preloadedModules = new Set<string>();
const navListeners = new Set<(pending: boolean) => void>();
let routerLoading = false;
let gesturePending = false;
let gestureTimer: ReturnType<typeof setTimeout> | null = null;
let lastNotified = false;

function emitNavState() {
  const pending = routerLoading || gesturePending;
  if (pending === lastNotified) return;
  lastNotified = pending;
  for (const listener of navListeners) listener(pending);
}

/** True while a bottom-tab press or React Router navigation is in flight. */
export function isNavigationPending(): boolean {
  return routerLoading || gesturePending;
}

/** Subscribes to transitions into/out of pending navigation state. Returns unsubscribe. */
export function onNavigationActivity(listener: (pending: boolean) => void): () => void {
  navListeners.add(listener);
  return () => { navListeners.delete(listener); };
}

/** Called from root whenever React Router navigation.state changes. */
export function setRouterNavigating(loading: boolean): void {
  routerLoading = loading;
  if (!loading && gesturePending) {
    gesturePending = false;
    if (gestureTimer !== null) {
      clearTimeout(gestureTimer);
      gestureTimer = null;
    }
  }
  emitNavState();
}

/** Marks an intentional tab press before click fires so WebGL pauses immediately. */
export function notifyNavigationStart(): void {
  gesturePending = true;
  if (gestureTimer !== null) clearTimeout(gestureTimer);
  // Safety release if the pointer lifts outside the tab and never triggers a navigation.
  gestureTimer = setTimeout(() => {
    gestureTimer = null;
    gesturePending = false;
    emitNavState();
  }, 600);
  emitNavState();
}

/** Releases an uncompleted press (pointercancel) so background effects can resume. */
export function cancelNavigationStart(): void {
  if (!gesturePending) return;
  gesturePending = false;
  if (gestureTimer !== null) {
    clearTimeout(gestureTimer);
    gestureTimer = null;
  }
  emitNavState();
}

function matchManifestRoute(pathname: string): ManifestRoute | null {
  if (typeof window === "undefined") return null;
  const routes = (window as Window & { __reactRouterManifest?: RouterManifest }).__reactRouterManifest?.routes;
  if (!routes) return null;
  const clean = pathname.replace(/^\/+|\/+$/g, "");
  for (const route of Object.values(routes)) {
    if (!route || route.parentId !== "root") continue;
    if (clean === "") {
      if (route.index) return route;
    } else if (route.path === clean) {
      return route;
    }
  }
  return null;
}

function appendModulePreload(href: string): void {
  if (!href || preloadedModules.has(href) || typeof document === "undefined") return;
  preloadedModules.add(href);
  if (document.head.querySelector(`link[rel="modulepreload"][href="${CSS.escape(href)}"]`)) return;
  const link = document.createElement("link");
  link.rel = "modulepreload";
  link.href = href;
  document.head.appendChild(link);
}

/** Injects <link rel="modulepreload"> for a top-level route's immutable JS chunks (zero .data reads). */
export function preloadRouteModules(href: string): ManifestRoute | null {
  if (typeof window === "undefined") return null;
  const url = new URL(href, window.location.origin);
  const route = matchManifestRoute(url.pathname);
  if (!route) return null;
  appendModulePreload(route.module);
  if (route.imports) {
    for (const dep of route.imports) appendModulePreload(dep);
  }
  return route;
}

/**
 * On mobile viewports, preloads sibling bottom-tab JS chunks during idle after hydration so
 * cold tab taps avoid serial JS->data waterfalls. Never issues .data requests.
 */
export function scheduleIdleTabModulePreload(hrefs: readonly string[]): () => void {
  if (typeof window === "undefined") return () => {};
  const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
  if (saveData || !window.matchMedia("(max-width: 960px)").matches) return () => {};

  let cancelled = false;
  let idleId: number | null = null;
  const run = () => {
    idleId = null;
    if (cancelled) return;
    for (const href of hrefs) preloadRouteModules(href);
  };
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  const timer = window.setTimeout(() => {
    if (cancelled) return;
    if (win.requestIdleCallback) idleId = win.requestIdleCallback(run, { timeout: 600 });
    else run();
  }, 350);

  return () => {
    cancelled = true;
    clearTimeout(timer);
    if (idleId !== null) win.cancelIdleCallback?.(idleId);
  };
}

/**
 * Called on an intentional bottom-tab pointerdown: ensures the target route's JS modules are
 * preloaded and primes a deduped in-flight .data request for pageReuse routes so click 80-150ms
 * later adopts the already-started response.
 */
export function warmTabTarget(href: string): void {
  if (typeof window === "undefined") return;
  const route = preloadRouteModules(href);
  if (!route?.hasLoader || !route.hasClientLoader) return;
  primeRouteData(new URL(href, window.location.origin), route.id);
}
