import { createContext, useContext, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { dailyArtBanner, dailyArtForDate, type DailyArtTheme } from "@aihot/site/daily-art";
import { dailyArtClock, type DailyArtClock } from "./daily-art";

const DailyArtContext = createContext<{ date: string; theme: DailyArtTheme } | null>(null);

/** Hydrates on the server's day, then follows that public calendar while the tab stays open. */
export function DailyArtProvider({ clock, children }: { clock: DailyArtClock | null; children: ReactNode }) {
  const [date, setDate] = useState(clock?.date ?? null);
  useEffect(() => {
    if (!clock) return;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      clearTimeout(timer);
      const current = dailyArtClock(Date.now(), clock.timeZone);
      setDate(current.date);
      timer = setTimeout(refresh, Math.max(1, current.until - Date.now() + 25));
    };
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    refresh();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", refresh);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", refresh);
    };
  }, [clock?.date, clock?.timeZone]);
  return <DailyArtContext.Provider value={date ? { date, theme: dailyArtForDate(date) } : null}>{children}</DailyArtContext.Provider>;
}

export const useDailyArt = () => useContext(DailyArtContext);

export function dailyArtStyle(theme: DailyArtTheme): CSSProperties {
  return { "--daily-art-accent": theme.accent, "--daily-art-ink": theme.ink, "--daily-art-paper": theme.paper, "--daily-art-focus": `${theme.focus}%` } as CSSProperties;
}

export function DailyArtImage({ theme, className, sizes = "100vw" }: { theme: DailyArtTheme; className: string; sizes?: string }) {
  return <img src={dailyArtBanner(theme, 1600)} srcSet={`${dailyArtBanner(theme, 800)} 800w, ${dailyArtBanner(theme, 1600)} 1600w`}
    sizes={sizes} alt="" decoding="async" fetchPriority="high" className={className} />;
}
