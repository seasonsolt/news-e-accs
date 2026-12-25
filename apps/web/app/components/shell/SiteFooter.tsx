import { Link } from "../../lib/navigation";
import { LanguageSwitch } from "./LanguageSwitch";
import { Text, useLocale, useTranslate } from "../../lib/i18n";
// The foot of every page: preferences (appearance, motion), the rules and feeds, the contact address and the ICP number.
// These lived at the foot of the sidebar before the deck's top bar replaced it.
import { SITE } from "@aihot/site";
import { useLocation } from "react-router";

import { ThemeSwitch } from "./ThemeSwitch";
import { isNightPage } from "./nav";
import { MotionSwitch } from "../../features/motion/MotionSwitch";

export function SiteFooter({ christmas = false }: { christmas?: boolean }) {
  const tx = useTranslate();
  const locale = useLocale();
  // A theme choice would change nothing on these pages.
  const night = isNightPage(useLocation());
  // Phones: links at least 44x44 so short labels like RSS are easy to tap.
  const linkClass = "inline-flex min-h-11 min-w-11 items-center justify-center lg:min-h-0 lg:min-w-0 transition-colors duration-150 hover:text-ink";
  const sep = <span aria-hidden="true" className="hidden select-none text-line-strong lg:inline">·</span>;
  return (
    <footer className="site-footer">
      <div className="site-footer-inner">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-0 text-[13px] text-ink-4 lg:gap-x-2.5 lg:gap-y-2">
          {SITE.footerNote && <><span className="hidden text-ink-3 lg:inline">{tx(SITE.footerNote)}</span>{sep}</>}
          <Link to="/terms" className={linkClass}><Text value="使用规则" /></Link>
          {sep}
          <Link to="/privacy" className={linkClass}><Text value="隐私说明" /></Link>
          {sep}
          <a href={`/feed/v2${locale === "zh" ? "/zh" : ""}/picks.xml`} className={linkClass}>RSS</a>
          {SITE.contactEmail && <>{sep}<a href={`mailto:${SITE.contactEmail}`} className={linkClass}>{SITE.contactEmail}</a></>}
          {SITE.github && <>{sep}<a href={SITE.github} target="_blank" rel="noopener noreferrer" className={linkClass}>GitHub</a></>}
          {SITE.poweredBy && <>{sep}<a href={SITE.poweredBy.url} target="_blank" rel="noopener" className={linkClass}>{tx("由 {0} 驱动", SITE.poweredBy.name)}</a></>}
          {SITE.icp && (
            <>
              {sep}
              <a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer" className={linkClass}>
                {SITE.icp}
              </a>
            </>
          )}
          <div className="flex w-full flex-wrap items-center gap-x-2.5 gap-y-1 pt-1 lg:contents">
            <span aria-hidden="true" className="mx-1 hidden h-3 w-px bg-line-strong lg:inline-block" />
            <span className="font-display text-[18px] italic tracking-[0.015em] text-ink-3">Accelerate.</span>
            {christmas && (
              <span className="festive-greeting">
                <span className="festive-star" aria-hidden="true">✦</span>
                <Text value="圣诞快乐 · 愿火常明" />
              </span>
            )}
          </div>
        </div>
        <div className="site-footer-controls flex flex-wrap items-center gap-2">
          <LanguageSwitch />
          {!night && <ThemeSwitch className="w-[144px] lg:w-[116px]" />}
          <MotionSwitch className="site-footer-motion" />
        </div>
      </div>
    </footer>
  );
}
