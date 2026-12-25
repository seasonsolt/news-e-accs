// Public pages already rendered in this document can be revisited until their server deadline.
// Nothing persists across a document reload; list snapshots separately own the reader's position.
import { UNSAFE_SingleFetchRedirectSymbol, UNSAFE_decodeViaTurboStream, type ClientLoaderFunctionArgs, type ShouldRevalidateFunction } from 'react-router';

const pages = new Map<string, unknown>();
const MAX_PAGES = 16;
const FALLBACK = Symbol('page-reuse-fallback');
const INFLIGHT_MAX_AGE_MS = 10_000;
const inflight = new Map<string, { promise: Promise<unknown>; startedAt: number }>();

const addressOf = (url: URL) => url.pathname + url.search;
const deadlineOf = (value: unknown) => (value as { expiresAt?: number } | null)?.expiresAt ?? 0;

function rememberPageData(held: string, value: unknown): void {
  if (deadlineOf(value) <= Date.now()) return;
  pages.delete(held);
  pages.set(held, value);
  if (pages.size > MAX_PAGES) pages.delete(pages.keys().next().value!);
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value); },
      (error) => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}

export function hasFreshPage(url: URL): boolean {
  return deadlineOf(pages.get(addressOf(url))) > Date.now();
}

/**
 * Starts a single deduped Single Fetch .data request for a bottom-tab gesture press (pointerdown)
 * so the subsequent click adopts the in-flight promise instead of starting a fresh network RTT.
 * Only clean 200 route payloads are adopted; redirects and errors fall back to React Router's
 * own serverLoader() handling without losing status or boundary behaviour.
 */
export function primeRouteData(url: URL, routeId: string): void {
  if (typeof window === 'undefined' || navigator.onLine === false) return;
  const held = addressOf(url);
  if (deadlineOf(pages.get(held)) > Date.now()) return;
  const existing = inflight.get(held);
  if (existing && Date.now() - existing.startedAt < INFLIGHT_MAX_AGE_MS) return;

  const dataUrl = new URL(url.href);
  dataUrl.pathname = dataUrl.pathname.endsWith('/') ? `${dataUrl.pathname}_.data` : `${dataUrl.pathname}.data`;
  dataUrl.searchParams.set('_routes', routeId);

  const entry = {
    startedAt: Date.now(),
    promise: fetch(dataUrl.pathname + dataUrl.search, { credentials: 'same-origin' })
      .then(async (res): Promise<unknown> => {
        if (res.status !== 200 || !res.body) return FALLBACK;
        const { value } = await UNSAFE_decodeViaTurboStream(res.body, window);
        if (!value || typeof value !== 'object') return FALLBACK;
        const decoded = value as Record<string | symbol, { data?: unknown; error?: unknown } | undefined>;
        if (UNSAFE_SingleFetchRedirectSymbol in decoded) return FALLBACK;
        const routeResult = decoded[routeId];
        if (!routeResult || 'error' in routeResult || !('data' in routeResult)) return FALLBACK;
        rememberPageData(held, routeResult.data);
        return routeResult.data;
      })
      .catch(() => FALLBACK)
      .finally(() => {
        if (inflight.get(held) === entry) inflight.delete(held);
      }),
  };
  inflight.set(held, entry);
}

/**
 * A page's client loader and the router hook that goes with it, made together so they agree on `key`.
 * `key` names the result an address reads, as the address that holds it. Addresses with one key share
 * that result (the tabs of a page that reads the same data) and only the first read asks the server.
 * By default every address has its own.
 */
export function pageReuse<T>(key: (url: URL) => string = addressOf) {
  async function clientLoader({ request, serverLoader }: ClientLoaderFunctionArgs) {
    const url = new URL(request.url);
    const held = key(url);
    const previous = pages.get(held);
    pages.delete(held);
    if (deadlineOf(previous) > Date.now()) {
      pages.set(held, previous);
      return previous as Awaited<ReturnType<typeof serverLoader<T>>>;
    }
    const pending = inflight.get(held) ?? inflight.get(addressOf(url));
    if (pending) {
      const primed = await raceAbort(pending.promise, request.signal);
      if (primed !== FALLBACK) {
        if (!request.signal.aborted) rememberPageData(held, primed);
        return primed as Awaited<ReturnType<typeof serverLoader<T>>>;
      }
    }
    // On hydration this is the HTML's own result, without another HTTP request.
    const result = await serverLoader<T>();
    if (!request.signal.aborted) rememberPageData(held, result);
    return result;
  }
  clientLoader.hydrate = true as const;

  const shouldRevalidate: ShouldRevalidateFunction = ({ currentUrl, nextUrl, defaultShouldRevalidate }) => {
    // Revalidator/retry, or tapping the current page again: ask for its data normally.
    if (defaultShouldRevalidate && addressOf(currentUrl) === addressOf(nextUrl)) pages.delete(key(nextUrl));
    // Moving between addresses that share a result still runs the loader, which keeps the result while it is fresh.
    return defaultShouldRevalidate || key(currentUrl) === key(nextUrl);
  };

  return { clientLoader, shouldRevalidate };
}
