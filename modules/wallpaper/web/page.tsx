import { copyText } from "@aihot/web/lib/clipboard";
import { useEffect, useState, type FormEvent } from "react";
import { useLoaderData } from "react-router";
import { loadOr404 } from "@aihot/web/lib/api.server";
import { useLocale, useTranslate, localeFromMatches, translate } from "@aihot/web/lib/i18n";
import { pageMeta } from "@aihot/web/lib/seo";
interface Wallpaper { id: number; day: string; title: string; preview: string }
const STORAGE = "aihot.wallpaper.key";
export const loader = ({ request }: { request: Request }) => loadOr404<Wallpaper[]>("/api/site/wallpapers", { request, signal: request.signal });
export function meta({ matches }: { matches?: Array<{ id: string; data?: unknown }> } = {}) {
  const locale = localeFromMatches(matches ?? []);
  return pageMeta({ title: translate(locale, "Daily 4K wallpaper"), description: translate(locale, "A new 4K wallpaper every day. Subscribe for 100 credits (10 credits per wallpaper)."), path: "/products/wallpaper" }, locale);
}
async function claim(body: object) {
  const res = await fetch("/api/site/wallpaper/claim", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
  if (!res.ok) throw new Error("claim failed");
  return res.json();
}
export default function Page() {
  const list = useLoaderData<Wallpaper[]>();
  return <WallpaperPage list={list} />;
}
export function WallpaperPage({ list }: { list: Wallpaper[] }) {
  const tx = useTranslate();
  const lang = useLocale();
  const [key, setKey] = useState("");
  const [credits, setCredits] = useState<number | null>(null);
  const [email, setEmail] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [rotate, setRotate] = useState(false);
  const [origin, setOrigin] = useState("");
  const [copied, setCopied] = useState("");
  const save = (value: string) => { setKey(value); try { localStorage.setItem(STORAGE, value); } catch {} };
  useEffect(() => {
    setOrigin(location.origin);
    const params = new URLSearchParams(location.hash.slice(1));
    const incoming = params.get("key");
    const token = params.get("token");
    if (incoming || token) history.replaceState(null, "", location.pathname + location.search);
    if (incoming) save(incoming);
    else if (token) { void claim({ token }).then((data) => save(data.key)).catch(() => setNotice("Your link is invalid or your subscription is inactive. Request a new link below.")); }
    else { try { setKey(localStorage.getItem(STORAGE) ?? ""); } catch {} }
  }, []);
  useEffect(() => {
    if (!key) return;
    let active = true;
    const refresh = () => fetch(`/api/site/wallpaper/me?key=${encodeURIComponent(key)}`, { cache: "no-store" }).then(async (res) => {
      if (!active) return;
      if (res.status === 401 || res.status === 403) { setKey(""); setCredits(null); try { localStorage.removeItem(STORAGE); } catch {} setNotice("Your link is invalid or your subscription is inactive. Request a new link below."); return; }
      if (!res.ok) throw new Error();
      const data = await res.json(); if (active) setCredits(data.credits);
    }).catch(() => { if (active) setNotice("Please try again later."); });
    void refresh(); window.addEventListener("focus", refresh);
    return () => { active = false; window.removeEventListener("focus", refresh); };
  }, [key]);
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setNotice("");
    try { await claim({ email, lang }); setNotice("Please check your email."); }
    catch { setNotice("Please try again later."); }
    finally { setBusy(false); }
  }
  const link = (day: string, cut: string) => `/products/wallpaper/${day}/${cut}.jpg?key=${encodeURIComponent(key)}`;
  const downloads = (day: string) => <div className="mt-3 flex flex-wrap gap-2.5">{["desktop", "phone"].map((cut) => <a key={cut} className="tap-scale inline-flex min-h-11 items-center rounded-full border border-line-strong bg-surface px-4 text-[14px] font-medium text-ink transition-colors hover:border-accent hover:text-accent" href={link(day, cut)} target="_blank" rel="noreferrer">{tx(cut === "desktop" ? "Desktop" : "Phone")}</a>)}</div>;
  return <main className="mx-auto max-w-5xl space-y-8 pb-10 pt-6">
    <header><div className="flex items-center gap-4"><img src="/media/products/wallpaper.svg" alt="" width={56} height={56} className="size-14 shrink-0" /><h1 className="text-[28px] font-[900] leading-[1.15] tracking-[-0.01em] text-ink lg:text-[36px]">{tx("Daily 4K wallpaper")}</h1></div><p className="mt-3 text-[16px] leading-relaxed text-ink-3">{tx("A new 4K wallpaper every day. Subscribe for 100 credits (10 credits per wallpaper).")}</p></header>
    {list[0] ? <section><img className="h-auto w-full rounded-card" src={list[0].preview} alt={list[0].title} width={1600} height={900} /><h2 className="mt-3 text-[20px] font-semibold text-ink">{list[0].title} · {list[0].day}</h2>{key && downloads(list[0].day)}</section> : <p>{tx("No wallpaper yet. Check back soon.")}</p>}
    <p className="text-[14px] text-ink-3">{tx("Phone scenes are AI previews. Downloads contain only the wallpaper.")}</p>
    {notice && <p role="status" className="text-[14px] text-ink-2">{tx(notice)}</p>}
    {(!key || rotate) && <form onSubmit={submit} className="card space-y-3 p-5"><label className="block text-[14px] font-medium text-ink">{tx("Email address")}<input className="mobile-field mt-2 block min-h-11 w-full rounded-control bg-well p-3 text-[16px] text-ink outline-none ring-1 ring-inset ring-line-strong focus:bg-surface focus:ring-accent" type="email" required maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" inputMode="email" /></label><button className="tap-scale inline-flex min-h-11 w-full items-center justify-center rounded-full bg-accent px-5 text-[14px] font-semibold text-accent-contrast disabled:opacity-60 sm:w-auto" disabled={busy}>{tx("Get my wallpaper link")}</button><p className="text-[14px] text-ink-3">{tx("Subscribers receive a link; new readers receive a confirmation email first.")}</p></form>}
    {key && <section className="card space-y-4 p-5"><p>{tx("Credits remaining")}: {credits ?? "…"}</p><p>{tx("Wallpapers available")}: {credits === null ? "…" : Math.floor(credits / 10)}</p>{credits !== null && credits < 10 && <p>{tx("Not enough credits for a new wallpaper. Thank you for your support.")}</p>}<h2 className="text-[20px] font-bold">{tx("Daily automatic updates")}</h2>
      {["desktop", "phone"].map((cut) => <div key={cut} className="flex min-w-0 flex-wrap items-center gap-2"><input className="mobile-field min-h-11 min-w-0 flex-1 rounded-control bg-well px-3 py-2 text-[16px] text-ink outline-none ring-1 ring-inset ring-line-strong focus:bg-surface focus:ring-accent lg:text-[14px]" aria-label={tx(cut === "desktop" ? "Desktop" : "Phone")} readOnly value={origin + link("today", cut)} /><button type="button" className="tap-scale inline-flex min-h-11 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface px-4 text-[14px] font-medium text-ink transition-colors hover:border-accent hover:text-accent" onClick={async () => { try { await copyText(origin + link("today", cut)); setCopied(cut); } catch { setNotice("Please try again later."); } }}>{tx(copied === cut ? "Copied" : "Copy")}</button></div>)}
      <p className="text-[14px] leading-relaxed text-ink-3">{tx("iOS Shortcuts: Get Contents of URL → Set Wallpaper. Create a daily personal automation for 7 AM and choose Run Immediately.")}</p><p className="text-[14px] leading-relaxed text-ink-3">{tx("macOS Shortcuts: Get Contents of URL → Set Desktop Picture. Schedule it daily; confirm the action names on your system version.")}</p><p className="text-[14px] text-ink-3">{tx("This link grants access to your credits. Do not share it.")}</p><button type="button" className="inline-flex min-h-11 items-center text-[14px] font-medium text-accent underline underline-offset-4" onClick={() => setRotate(true)}>{tx("Request a new link")}</button></section>}
    <section><h2 className="text-[24px] font-bold text-ink">{tx("Archive")}</h2><p className="my-3 text-[14px] text-ink-3">{tx("The first download of each day costs 10 credits. Both sizes and repeat downloads of that day are included.")}</p><div className="grid gap-5 sm:grid-cols-2">{list.map((wallpaper) => <article key={wallpaper.id}><img className="h-auto w-full rounded-card" src={wallpaper.preview} alt={wallpaper.title} width={1600} height={900} loading="lazy" /><h3 className="mt-3 text-[16px] font-semibold text-ink">{wallpaper.title} · {wallpaper.day}</h3>{key && downloads(wallpaper.day)}</article>)}</div></section>
  </main>;
}
