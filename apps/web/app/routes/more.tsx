import { Link } from "../lib/navigation";
import { localeFromMatches, Text, useLocale, useTranslate } from "../lib/i18n";
import { POLICY, SITE } from "@aihot/site";
import { FEATURES } from "@aihot/industry/features";
import type { ReactNode } from "react";
import { useLocation, useNavigate, useRouteLoaderData } from "react-router";
import type { loader as rootLoader } from "../root";
import { useChangelogDot } from "../components/shell/changelog";
import { edgeTtl } from "../lib/api.server";
import { webModules } from "../site-modules";
import { pageMeta } from "../lib/seo";
import { setFontPreference, useFontPreference, useStarred } from "../lib/local-state";
import { languageSwitchPath, rememberLanguage, type Locale } from "../lib/locale";
import { Select } from "../components/ui/Controls";
import { MotionSwitch } from "../features/motion/MotionSwitch";
import { ThemeSwitch } from "../components/shell/ThemeSwitch";
import { MORE_MENU } from "../components/shell/nav";
import { recordEngagement } from "../lib/engagement";
import { IconBolt, IconChevronRight, IconSun } from "../components/icons";
import { TimeDial } from "../features/chrono/TimeMachine";
import { useAt, withAt } from "../features/chrono/at";
import { Deck } from "../components/shell/Deck";

export function headers() {
  return edgeTtl(300);
}

export function meta({ matches }: { matches?: Array<{ id: string; data?: unknown }> } = {}) {
  return pageMeta({ title: "更多", path: "/more", noindex: true }, localeFromMatches(matches ?? []));
}

type Row = { to: string; label: string; icon: ReactNode; note?: string };

/** The 更多 menu's groups (nav.ts), then the modules' tools; 订阅日报 is the card above them. */
function groups(): Array<{ title: string; rows: Row[] }> {
  const menu = MORE_MENU.map((g) => ({
    title: g.title,
    rows: g.items.filter((item) => item.to !== "/subscribe").map((item) => ({ to: item.to, label: item.label, note: item.note, icon: <item.icon size={18} /> })),
  })).filter((g) => g.rows.length > 0);
  const tools = webModules().flatMap((m) => m.tools ?? []);
  return [...menu, ...(tools.length ? [{ title: "工具", rows: tools }] : [])];
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h2 className="mobile-eyebrow mb-2 px-1 text-[12px] font-semibold uppercase tracking-[0.08em] text-ink-3 lg:font-sans">{title}</h2>
      <div className="mobile-grouped-list card overflow-hidden">
        <ul className="divide-y divide-line-soft">{children}</ul>
      </div>
    </section>
  );
}

const ICON_WELL = "grid size-8 shrink-0 place-items-center rounded-control bg-well text-ink-3";

/** Native 1-tap language pill in /more: keeps English <main> strictly Latin ("Chinese") so cache.test.ts stays green. */
function MoreLanguageSwitch() {
  const locale = useLocale();
  const navigate = useNavigate();
  const { pathname, search, hash } = useLocation();
  const choose = (value: Locale) => {
    if (value === locale) return;
    rememberLanguage(value);
    void navigate(languageSwitchPath(pathname, search, hash, value));
  };
  const btn = (active: boolean) =>
    `tap-scale inline-flex h-11 items-center justify-center rounded-full px-3.5 text-[13px] font-medium whitespace-nowrap transition-colors lg:h-8 ${active ? "bg-surface text-ink shadow-[var(--shadow-thumb)] ring-1 ring-line dark:bg-raised" : "text-ink-3 hover:text-ink"}`;
  return (
    <div role="group" aria-label={locale === "en" ? "Edition language" : "版本语言"} className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-line bg-bg-sunk p-[2px]">
      <button type="button" aria-pressed={locale === "en"} onClick={() => choose("en")} className={btn(locale === "en")}>English</button>
      <button type="button" aria-pressed={locale === "zh"} onClick={() => choose("zh")} className={btn(locale === "zh")}>{locale === "en" ? "Chinese" : "中文"}</button>
    </div>
  );
}

export default function MorePage() {
  const tx = useTranslate();
  const locale = useLocale();
  const at = useAt();
  const font = useFontPreference();
  const starredCount = useStarred().length;
  const root = useRouteLoaderData<typeof rootLoader>("root");
  const changelogDot = useChangelogDot(root?.changelogVersion ?? null);
  const footLink = "inline-flex min-h-11 min-w-11 items-center justify-center px-2.5 transition-colors hover:text-ink-2 lg:min-h-0 lg:min-w-0";
  return (
    <div className="mx-auto max-w-[var(--page-max-reading)] pb-8">
      <Deck compact light="dawn" label={tx("更多")} title={tx("更多")} description={<span className="hidden lg:block">{tx("阅读、了解 e/acc、创作、收藏与偏好设置。")}</span>} />
      <Link to="/subscribe" onClick={() => recordEngagement("subscribe_click")} className="card tap-scale mt-4 flex items-center justify-between gap-3 p-4 lg:mt-5">
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="text-[16px] font-semibold text-ink"><Text value="订阅每日日报" /></span>
          <span className="text-[13px] text-ink-3"><Text value="邮件或 RSS，免费。" /></span>
        </span>
        <span className="deck-button is-primary shrink-0"><Text value="订阅" /></span>
      </Link>
      <div className="mt-6 grid grid-cols-1 gap-x-8 gap-y-6 lg:mt-8 lg:grid-cols-2 lg:items-start lg:gap-x-10 lg:gap-y-9 xl:grid-cols-3">
        {[...groups(), { title: "偏好", rows: [] }].map((g) => (
          <Group key={g.title} title={tx(g.title)}>
            {g.rows.map((r) => (
              <li key={r.to}>
                <Link to={withAt(r.to, at)} className="tap-row flex min-h-[52px] items-center gap-3 px-4 py-2 text-[16px] font-medium text-ink transition-colors active:bg-bg-sunk lg:min-h-[54px] lg:py-2.5 lg:hover:bg-bg-sunk">
                  <span className={ICON_WELL}>{r.icon}</span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex items-center gap-2 truncate">{tx(r.label)}{r.to === "/changelog" && changelogDot && <span className="size-1.5 shrink-0 rounded-full bg-hot" aria-label={tx("有新的更新")} />}</span>
                    {r.note && <span className="hidden truncate text-[13px] font-normal text-ink-4 lg:block">{tx(r.note)}</span>}
                  </span>
                  {r.to === "/starred" && starredCount > 0 && (
                    <span className="num shrink-0 text-[13px] font-normal text-ink-4">{starredCount}</span>
                  )}
                  <IconChevronRight size={16} className="shrink-0 text-ink-4" />
                </Link>
              </li>
            ))}
            {g.title === "偏好" && (
              <>
                <li className="flex min-h-[56px] items-center gap-3 px-4 py-2 text-[16px] font-medium text-ink">
                  <span className={ICON_WELL} aria-hidden="true">
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="9" />
                      <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
                    </svg>
                  </span>
                  <span className="min-w-0 flex-1"><Text value="语言" /></span>
                  <MoreLanguageSwitch />
                </li>
                <li className="flex min-h-[56px] items-center gap-3 px-4 py-2 text-[16px] font-medium text-ink">
                  <span className={ICON_WELL}><IconSun size={17} /></span>
                  <span className="min-w-0 flex-1"><Text value="外观" /></span>
                  <ThemeSwitch className="w-[136px] shrink-0" />
                </li>
                <li className="flex min-h-[56px] items-center gap-3 px-4 py-2 text-[16px] font-medium text-ink">
                  <span className={ICON_WELL}><IconBolt size={17} /></span>
                  <span className="min-w-0 flex-1"><Text value="动效" /></span>
                  <MotionSwitch className="shrink-0 whitespace-nowrap" />
                </li>
                <li className="flex min-h-[56px] items-center gap-3 px-4 py-2 text-[16px] font-medium text-ink">
                  <span className={`${ICON_WELL} text-[13px] font-semibold`} aria-hidden="true">Aa</span>
                  <span className="min-w-0 flex-1"><Text value="字体" /></span>
                  <Select aria-label={tx("字体")} value={font ?? "system"} onChange={(e) => setFontPreference(e.target.value === "browser" ? "browser" : null)}>
                    <option value="system">{tx("默认字体")}</option>
                    <option value="browser">{tx("浏览器默认字体")}</option>
                  </Select>
                </li>
                {FEATURES.timeMachine && (
                  <li className="p-4">
                    <TimeDial bounds={root?.timeBounds ?? null} />
                  </li>
                )}
              </>
            )}
          </Group>
        ))}
      </div>
      <div className="mt-8 flex flex-wrap items-center justify-center gap-x-1 gap-y-1 border-t border-line pt-4 text-[13px] text-ink-4 lg:hidden">
        <Link to="/terms" className={footLink}>{tx(POLICY.terms.name)}</Link>
        <Link to="/privacy" className={footLink}><Text value="隐私说明" /></Link>
        <a href={`/feed/v2${locale === "zh" ? "/zh" : ""}/picks.xml`} className={footLink}>RSS</a>
        {SITE.github && <a href={SITE.github} target="_blank" rel="noopener noreferrer" className={footLink}>GitHub</a>}
      </div>
    </div>
  );
}
