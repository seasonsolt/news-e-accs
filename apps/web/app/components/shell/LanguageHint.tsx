import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { useLocale } from "../../lib/i18n";
import { hasChineseRoute, languagePreference, languageSwitchPath, prefersChinese, rememberLanguage, type Locale } from "../../lib/locale";
import { IconClose } from "../icons";

/** Offer the Chinese edition to a Chinese-first browser that has not chosen yet. URLs never redirect:
 * the hint appears only after hydration, and either answer is remembered so it never asks again. */
export function LanguageHint() {
  const locale = useLocale();
  const navigate = useNavigate();
  const { pathname, search, hash } = useLocation();
  const [offered, setOffered] = useState(false);
  useEffect(() => {
    setOffered(languagePreference(document.cookie) === null && prefersChinese(navigator.languages?.length ? navigator.languages : [navigator.language]));
  }, []);
  if (!offered || locale !== "en" || !hasChineseRoute(pathname)) return null;
  function choose(value: Locale) {
    rememberLanguage(value);
    setOffered(false);
    if (value === "zh") void navigate(languageSwitchPath(pathname, search, hash, value));
  }
  return (
    <div role="region" aria-label="语言" lang="zh-CN"
      className="language-hint anim-notice-in fixed bottom-[calc(var(--bottom-offset)+12px)] left-[var(--gutter-l)] right-[var(--gutter-r)] z-30 flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface py-1 pl-4 pr-1 text-[13px] text-ink-2 shadow-[var(--shadow-pop)] lg:bottom-6 lg:left-6 lg:right-auto lg:min-h-0 lg:gap-2 lg:bg-surface/92 lg:py-1.5 lg:pr-1.5 lg:backdrop-blur-md">
      <span className="min-w-0 flex-1 truncate">本页有中文版</span>
      <button type="button" onClick={() => choose("zh")} className="inline-flex min-h-11 shrink-0 items-center rounded-full bg-accent px-3.5 font-medium text-accent-contrast transition-[opacity,transform] duration-160 ease-[var(--spring-snappy)] hover:opacity-92 active:scale-[0.96] lg:min-h-0 lg:px-3 lg:py-1.5">切换到中文</button>
      <button type="button" aria-label="继续看英文版" title="继续看英文版" onClick={() => choose("en")} className="flex size-11 shrink-0 items-center justify-center rounded-full text-ink-3 transition-[color,background-color,transform] duration-150 hover:bg-bg-sunk hover:text-ink active:scale-[0.92] lg:size-8">
        <IconClose size={15} />
      </button>
    </div>
  );
}
