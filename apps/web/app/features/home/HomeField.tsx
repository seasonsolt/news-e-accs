// The front page's opening screen: one wheat field with the 1:4:9 monolith in the current Beijing light
// (evening in dark mode), paired directly with today's daily/lead, the intelligence cost reading, and an
// immediate jump into the picks below—no multi-screen forced scroll walk.
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { FEATURES } from "@aihot/industry/features";
import { withSubject } from "@aihot/site";
import type { CostReading } from "@aihot/contracts/chronicle";
import { REPORT_NAMES, reportDateLabel, type TimelineCard } from "@aihot/contracts/site";
import { Text, useLocale, useTranslate } from "../../lib/i18n";
import { Link } from "../../lib/navigation";
import { isChristmasDay } from "../../lib/season";
import { chronicleHref } from "../chrono/TimeMachine";
import { useMotionAllowed } from "../motion/preferences";
import { isDaylight, skyGradient } from "../sky/sky.ts";
import { heroSky, leadCard, sourcesOf } from "./stations.ts";
import { startWalk, type WalkHandle } from "./walk.ts";
import "./home-field.css";
import "../sky/sky-nav.css";

/** The daily issue the first screen opens: its lead's headline, how many events it lists, and whether it is the day's own. */
export interface HomeDaily {
  key: string;
  title: string;
  count: number;
  today: boolean;
}

/** The two editorial lines alternate by day. */
const LINES = [
  "两百万年驯火，今天驯硅。",
  "火是体外胃，硅是体外脑。",
] as const;

/** Poetic lines when the reader taps the 1:4:9 monolith or calls Santa during Christmas. */
const SANTA_NOTES = [
  "给 1:4:9 石碑送来一份新算力——圣诞快乐。",
  "鲁道夫的红鼻子，是驯鹿界最早的开源信号灯。",
  "驯火两百万年，今晚驯鹿先歇一会儿。",
  "石碑收下了礼物：愿明年算力更便宜，人类更自由。",
] as const;

/** The issue the front page hands readers to, else the day's top pick. */
function Lead({ daily, card, past }: { daily: HomeDaily | null; card: TimelineCard | null; past: boolean }) {
  const tx = useTranslate();
  if (daily) return (
    <Link viewTransition to={`/daily/${daily.key}`} className="field-go" data-home-daily>
      <span className="field-go-kicker">{daily.today ? <Text value="今日日报" /> : `${tx(reportDateLabel("daily", daily.key))} ${tx(withSubject(REPORT_NAMES.daily))}`} · {tx("{0} 件事", daily.count)}</span>
      <span className="field-go-title">{daily.title}</span>
    </Link>
  );
  if (!card) return null;
  const sources = sourcesOf(card);
  return (
    <Link viewTransition to={`/items/${card.item.id}`} className="field-go" data-home-lead>
      <span className="field-go-kicker"><Text value={past ? "当天头条" : "今日头条"} />{sources > 1 && ` · ${tx("{0} 家信源", sources)}`}</span>
      <span className="field-go-title">{card.item.title}</span>
    </Link>
  );
}

/** The intelligence cost inscription, linked straight to the index from the first screen. */
function CostLine({ cost }: { cost: CostReading | null }) {
  const locale = useLocale();
  if (!cost) return null;
  const [year, month] = cost.since.split("-").map(Number) as [number, number];
  const ratio = cost.ratio >= 10 ? cost.ratio.toFixed(0) : cost.ratio.toFixed(1);
  const halving = cost.halvingMonths.toFixed(1);
  const monthName = new Date(Date.UTC(year, month - 1)).toLocaleDateString("en", { month: "long", timeZone: "UTC" });
  return (
    <p className="field-cost">
      <Link to="/index/cost-of-intelligence">
        {locale === "en"
          ? `The same intelligence, ${ratio}× cheaper since ${cost.reference} in ${monthName} ${year} · halves every ${halving} months →`
          : `同样的智能，自 ${year} 年 ${month} 月的 ${cost.reference} 便宜了 ${ratio} 倍 · 每 ${halving} 个月减半 →`}
      </Link>
    </p>
  );
}

export function HomeField({ heading, day, now, at, cards, daily, cost }: {
  /** The page's h1 for search engines; the line on screen is display copy. */
  heading: string;
  /** The page's Beijing day, and the hour the server read it (ms). */
  day: string;
  now: number;
  at: string | null;
  cards: TimelineCard[];
  daily: HomeDaily | null;
  cost: CostReading | null;
}) {
  const tx = useTranslate();
  const root = useRef<HTMLElement>(null);
  const walk = useRef<WalkHandle | null>(null);
  const still = !useMotionAllowed();
  const [listening, setListening] = useState(false);
  const [noteIndex, setNoteIndex] = useState(-1);
  const [noteVisible, setNoteVisible] = useState(false);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sky = heroSky(cards, now);
  const christmas = isChristmasDay(at ?? day);

  const showSantaNote = () => {
    setNoteIndex((i) => (i + 1) % SANTA_NOTES.length);
    setNoteVisible(true);
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNoteVisible(false), 5200);
  };

  useEffect(() => () => { if (noteTimer.current) clearTimeout(noteTimer.current); }, []);

  useEffect(() => {
    const handle = startWalk(root.current!, { hours: sky.hours, wind: sky.wind, still, snow: christmas, onStoneTap: showSantaNote });
    walk.current = handle;
    setListening(false);
    return () => { handle.stop(); walk.current = null; };
  }, [sky.hours, sky.wind, still, christmas]);

  const callSanta = () => {
    walk.current?.greet();
    showSantaNote();
  };

  const line = Math.abs(Math.floor(Date.parse(day) / 86_400_000)) % LINES.length;
  const daylight = isDaylight(sky.hours);
  const painted = christmas
    ? (daylight
      ? "linear-gradient(180deg, #74a0c3 0%, #b7d2e5 54%, #eef4f8 100%)"
      : "linear-gradient(180deg, #040c1c 0%, #0a1934 56%, #182d4d 100%)")
    : skyGradient(sky.hours);
  return (
    <section
      ref={root}
      className="home-field"
      data-sky={daylight ? "day" : "night"}
      data-season={christmas ? "christmas" : undefined}
      data-at={at ? "" : undefined}
      style={{ "--sky": painted } as CSSProperties}
      aria-label={tx("精选")}
    >
      <div className="field-stage" data-field-stage aria-hidden="true" />
      <div className="field-hero">
        <div className="field-words" data-words>
          <h1 className="sr-only">{heading}</h1>
          {christmas && (
            <p className="field-season">
              <span className="festive-star" aria-hidden="true">✦</span>
              <Text value="2026 圣诞特别版 · 冬日麦田" />
            </p>
          )}
          <p className="field-title"><Text value="这一次，" /><br /><Text value="石碑是我们自己立的。" /></p>
          <p className="field-sub">{tx(LINES[line]!)}</p>
          <Lead daily={daily} card={leadCard(cards)} past={!!at} />
          <div className="field-ways">
            <a href="#home-picks-title" className="field-button"><Text value="今日精选" /> ↓</a>
            {FEATURES.timeMachine && <Link to={chronicleHref(at)} className="field-link"><Text value="走进加速史 →" /></Link>}
            {FEATURES.eaccConcepts && <Link to="/manifesto" className="field-link"><Text value="读《降临派宣言》→" /></Link>}
          </div>
          <CostLine cost={cost} />
        </div>
      </div>
      {christmas && noteVisible && noteIndex >= 0 && (
        <p className="field-toast" role="status" aria-live="polite">
          <span className="festive-star" aria-hidden="true">✦</span>
          <span>{tx(SANTA_NOTES[noteIndex]!)}</span>
        </p>
      )}
      <div className="field-controls">
        {christmas && (
          <button
            type="button"
            className="field-santa"
            onClick={callSanta}
            title={tx("点击石碑或这里，唤圣诞老人投送礼物")}
          >
            <span aria-hidden="true">✦</span>
            <Text value="呼唤圣诞老人" />
          </button>
        )}
        <button
          type="button"
          className="field-wind"
          aria-pressed={listening}
          onClick={() => { walk.current?.listen(!listening); setListening(!listening); }}
        >
          <Text value={listening ? "关掉风声" : "听风"} />
        </button>
      </div>
    </section>
  );
}
