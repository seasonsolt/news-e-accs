import { FEATURES } from "@aihot/industry/features";
import { withSubject } from "@aihot/site";
import { Link } from "../../lib/navigation";
import { Text, useTranslate } from "../../lib/i18n";
import { REPORT_NAMES, reportDateLabel, type TimelineCard } from "@aihot/contracts/site";
import { beijingDate, beijingTime } from "@aihot/contracts/time";
import { dailyArtForDate } from "@aihot/site/daily-art";
import { DailyArtImage, dailyArtStyle, useDailyArt } from "../art/DailyArt";
import { chronicleHref } from "../chrono/TimeMachine";
import type { ChronicleNow, CostReading } from "@aihot/contracts/chronicle";
import { NowInstruments } from "../chrono/ChronicleNow";
import { weekdayShort } from "../../lib/format";
import { IconChevronRight } from "../../components/icons";
import { GlareHover } from "../motion/react-bits/GlareHover";

/** The day the page shows (the time machine's, else today), in a deck's kicker. */
export function TodayLabel({ at }: { at?: string | null }) {
  const tx = useTranslate();
  const day = at ?? beijingDate(Date.now());
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return (
    <span suppressHydrationWarning>
      {y}.{String(m).padStart(2, "0")}.{String(d).padStart(2, "0")} · {tx(weekdayShort(day))}
    </span>
  );
}

const sourcesOf = (c: TimelineCard) => (c.group ? c.group.additionalSourceCount + 1 : 1);

/** The day's lead: of the newest day's picks, the one most sources reported, then the highest scored. */
export function leadCard(cards: TimelineCard[]): TimelineCard | null {
  if (cards.length === 0) return null;
  const day = beijingDate(cards[0]!.anchorAt);
  return cards
    .filter((c) => beijingDate(c.anchorAt) === day && c.item.title)
    .reduce<TimelineCard | null>((best, c) => (!best || sourcesOf(c) > sourcesOf(best) || (sourcesOf(c) === sourcesOf(best) && (c.item.score ?? 0) > (best.item.score ?? 0)) ? c : best), null);
}

function LeadStory({ card, past }: { card: TimelineCard; past: boolean }) {
  const tx = useTranslate();
  const sources = sourcesOf(card);
  return (
    <Link viewTransition to={`/items/${card.item.id}`} className="home-lead group">
      <GlareHover />
      <span className="home-lead-kicker">
        <span className="inline-flex items-center gap-1.5 text-inherit">
          <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
          <Text value={past ? "当天头条" : "今日头条"} />
        </span>
        <span className="num inline-flex items-center gap-0.5">
          {sources > 1 && `${tx("{0} 家信源", sources)} · `}{beijingTime(card.anchorAt)}
          <IconChevronRight size={13} className="opacity-70 lg:hidden" />
        </span>
      </span>
      <span className="home-lead-title">{card.item.title}</span>
      <span className="home-lead-go inline-flex items-center gap-1">
        <Text value="读这件事" />
        <span aria-hidden="true" className="inline-block transition-transform duration-200 ease-[var(--spring-snappy)] group-hover:translate-x-1">→</span>
      </span>
    </Link>
  );
}

/** The daily issue the deck leads with: its lead's headline, how many events it lists, and whether it is the day's own. */
export interface HomeDaily {
  key: string;
  title: string;
  count: number;
  today: boolean;
}

/** The issue's lead in the deck: the headline opens the issue, the product the front page hands readers to. */
function DailyLead({ daily }: { daily: HomeDaily }) {
  const tx = useTranslate();
  return (
    <Link viewTransition to={`/daily/${daily.key}`} className="home-lead group" data-home-daily>
      <GlareHover />
      <span className="home-lead-kicker">
        <span className="inline-flex items-center gap-1.5 text-inherit">
          <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
          {daily.today ? <Text value="今日日报" /> : `${tx(reportDateLabel("daily", daily.key))} ${tx(withSubject(REPORT_NAMES.daily))}`}
        </span>
        <span className="num inline-flex items-center gap-0.5">
          {tx("{0} 件事", daily.count)}
          <IconChevronRight size={13} className="opacity-70 lg:hidden" />
        </span>
      </span>
      <span className="home-lead-title">{daily.title}</span>
      <span className="home-lead-go inline-flex items-center gap-1">
        <Text value="阅读这期日报" />
        <span aria-hidden="true" className="inline-block transition-transform duration-200 ease-[var(--spring-snappy)] group-hover:translate-x-1">→</span>
      </span>
    </Link>
  );
}

/** The two editorial lines alternate independently of the day's artwork. */
const LINES = [
  "人和 AI 正在共同演化，就像人和小麦。",
  "每一次提问都在喂养机器。它更强，我们更离不开它。",
] as const;

/**
 * The front page's first screen: the plate, the line and what it means, the day's lead (the daily's, else the picks'), and at the foot
 * the axis with one reading of how fast the curve is moving. Anything narrower than the plain front page
 * (a tag, a category) gets a compact deck instead.
 */
export function HomeHero({ label, heading, day, at, lead, daily, chronicle, cost }: { label: string; heading: string; /** The page's day as the server read it, which picks the face. */ day: string; at?: string | null; lead: TimelineCard | null; daily: HomeDaily | null; chronicle: ChronicleNow | null; cost: CostReading | null }) {
  const tx = useTranslate();
  const art = useDailyArt();
  const date = art?.date ?? day;
  const theme = art?.theme ?? dailyArtForDate(date);
  const line = LINES[(Date.parse(day) / 86_400_000) % LINES.length]!;
  return (
    <section className="deck home-hero is-daily-art" data-daily-art={theme.id} data-daily-art-date={date} style={dailyArtStyle(theme)} aria-label={label}>
      {/* Cover-fit to the hero's height, so a phone shows a slice of a much wider picture. */}
      <DailyArtImage theme={theme} className="deck-plate" />
      <div className="deck-shade" aria-hidden="true" />
      <div className="deck-inner">
        <div className="home-hero-copy">
          <h1 className="deck-heading">{heading}</h1>
          <div className="deck-kicker"><TodayLabel at={at} /><Text value="· 智能体时代" /></div>
          <div className="home-hero-intro">
            <div className="home-hero-prose">
              <p className="home-hero-title"><Text value="降临不是一个日期，" /><br /><Text value="而是一条曲线。" /></p>
              <p className="deck-desc">{tx(line)}<span className="home-hero-desc-more">{tx("我们每天记下这条曲线走到了哪里。")}</span></p>
            </div>
            {/* The walk cover's own unmarked 1:4:9 slab, isolated without its landscape. */}
            <div className="home-monolith" aria-hidden="true">
              <img src="/media/art/home-monolith.webp" width="475" height="1039" alt="" decoding="async" />
            </div>
          </div>
          <div className="home-hero-links">
            {chronicle && <Link to={chronicleHref(at ?? null)} className="home-hero-chronicle"><Text value="走进加速史 →" /></Link>}
            {FEATURES.eaccConcepts && <Link to="/manifesto" className="home-hero-manifesto"><Text value="读《降临派宣言》→" /></Link>}
          </div>
        </div>
        {daily ? <DailyLead daily={daily} /> : lead && <LeadStory card={lead} past={!!at} />}
        {chronicle && <NowInstruments now={chronicle} at={at ?? null} cost={cost} />}
      </div>
    </section>
  );
}
