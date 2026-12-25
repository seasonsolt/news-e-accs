import { useTranslate } from "../../lib/i18n";
import type { ReactNode } from "react";
import { IconMonitor, IconMoon, IconSun } from "../icons";
import { applyTheme, resolvedTheme, setThemePreference, useThemePreference } from "../../lib/local-state";

import { useMotionAllowed } from "../../features/motion/preferences";

type Choice = "dark" | "system" | "light";

const OPTIONS: Array<{ key: Choice; label: string; icon: ReactNode }> = [
  { key: "dark", label: "深色", icon: <IconMoon size={14} /> },
  { key: "system", label: "跟随系统", icon: <IconMonitor size={14} /> },
  { key: "light", label: "浅色", icon: <IconSun size={14} /> },
];

/** Three-way appearance switch with a sliding thumb: light gives each page its own light, dark keeps every page in the evening. */
export function ThemeSwitch({ className = "" }: { className?: string }) {
  const tx = useTranslate();
  const current: Choice = useThemePreference() ?? "system";
  const motionAllowed = useMotionAllowed();
  const index = OPTIONS.findIndex((o) => o.key === current);

  const choose = (key: Choice) => {
    const apply = () => {
      setThemePreference(key);
      applyTheme(resolvedTheme(key));
    };
    const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
    if (doc.startViewTransition && motionAllowed) {
      delete doc.documentElement.dataset.vt;
      doc.startViewTransition(apply);
    }
    else apply();
  };

  return (
    <div role="radiogroup" aria-label={tx("外观")} className={`theme-switch-track relative grid h-11 min-w-[144px] grid-cols-3 rounded-full border border-line-strong p-[3px] lg:h-8 lg:min-w-0 lg:border-line ${className}`}>
      <span
        aria-hidden="true"
        className="theme-switch-thumb absolute inset-y-[3px] left-[3px] w-[calc((100%-6px)/3)] rounded-full border border-line bg-raised shadow-[var(--shadow-thumb)] transition-transform duration-280 ease-[var(--spring-snappy)]"
        style={{ transform: `translateX(${index * 100}%)` }}
      />
      {OPTIONS.map((o) => (
        <button
          key={o.key}
          type="button"
          role="radio"
          aria-checked={current === o.key}
          title={tx(o.label)}
          onClick={() => choose(o.key)}
          className={`relative z-10 -my-[3px] flex min-h-11 items-center justify-center rounded-full transition-[color,transform] duration-160 ease-[var(--spring-snappy)] active:scale-[0.9] lg:my-0 lg:min-h-0 ${current === o.key ? "text-ink" : "text-ink-4 hover:text-ink-2"}`}
        >
          {o.icon}
          <span className="sr-only">{tx(o.label)}</span>
        </button>
      ))}
    </div>
  );
}
