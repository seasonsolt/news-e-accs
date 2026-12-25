// The top and the foot of a story page: the sky of the hour the story broke, and at the end the sky of the news
// before it, which leads there.
import { Fragment, useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import type { EarlierItemResponse } from "@aihot/contracts/site";
import { contentHtmlLanguage } from "../../lib/content-language";
import { beijingDate, beijingTime } from "@aihot/contracts/time";
import { useLocale, useTranslate } from "../../lib/i18n";
import { Link } from "../../lib/navigation";
import { useAt } from "../chrono/at";
import { paintedSky, pageLight } from "../sky/light.ts";
import { SkyPlate } from "../sky/SkyPlate";
import "../sky/sky-nav.css";

/** A headline that breaks only between its runs (headline.ts). */
export function Headline({ runs }: { runs: string[] }) {
  return runs.map((run, i) => {
    const text = run.replace(/([A-Za-z]) (?=\d)/g, "$1\u00a0");
    // Browsers also break after a hyphen: "GPT-6.2" is held together, its trailing space left outside.
    const hyphened = text.length <= 18 && /^(\S*-\S+)(\s*)$/.exec(text);
    return <Fragment key={i}>{i > 0 && <wbr />}{hyphened ? <><span className="whitespace-nowrap">{hyphened[1]}</span>{hyphened[2]}</> : text}</Fragment>;
  });
}

/** "2026年12月22日 05:30", the hour the sky is of. */
export function SkyTime({ at }: { at: string }) {
  const tx = useTranslate();
  const locale = useLocale();
  const [year, month, day] = beijingDate(at).split("-").map(Number);
  return <time dateTime={at}>{tx(`${year}年${month}月${day}日`)} {beijingTime(at)}{locale === "en" && " Beijing"}</time>;
}

// Phones pick the 800w plate instead of downloading the 2400w desktop crop; desktop keeps its taller sky slice.
const SIZES = "(max-width: 960px) 100vw, max(100vw, 150vh)";

export function StorySky({ at, onLeave, children }: { at: string; onLeave: (left: boolean) => void; children: ReactNode }) {
  const root = useRef<HTMLElement>(null);
  const past = useAt();
  const light = pageLight(at);
  useEffect(() => {
    const seen = new IntersectionObserver(([entry]) => onLeave(!entry!.isIntersecting));
    seen.observe(root.current!);
    return () => seen.disconnect();
  }, [onLeave]);
  return (
    <header ref={root} className="item-sky sky-head" data-at={past ? "" : undefined} style={{ "--painted-sky": paintedSky(light) } as CSSProperties}>
      <SkyPlate light={light} sizes={SIZES} />
      <div className="item-words">{children}</div>
    </header>
  );
}

export function EarlierSky({ item, headline }: { item: NonNullable<EarlierItemResponse["item"]>; headline: string[] }) {
  const tx = useTranslate();
  const locale = useLocale();
  const light = pageLight(item.timelineAt);
  return (
    <Link viewTransition to={`/items/${item.id}`} className="item-next" data-light={light} style={{ background: paintedSky(light) }}>
      <SkyPlate light={light} sizes={SIZES} lazy />
      <span className="item-next-words">
        <span>{tx("再往前")}　<SkyTime at={item.timelineAt} /></span>
        <strong lang={contentHtmlLanguage(item, locale) ?? "und"}><Headline runs={headline} /></strong>
      </span>
    </Link>
  );
}
