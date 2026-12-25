import { Link, useNavigate } from "../lib/navigation";
import { localeFromMatches, Text, useTranslate } from "../lib/i18n";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { data, useLoaderData, useLocation, useRouteLoaderData, type ShouldRevalidateFunction } from "react-router";
import { FEATURES } from "@aihot/industry/features";
import { MODULES } from "@aihot/site/modules";
import { AXIS_FUTURE_YEARS, BIG_BANG, decimalYear, eraAt, timeLabel, yearToDate, type ChronicleResponse } from "@aihot/contracts/chronicle";
import type { Route } from "./+types/chronicle";
import type { loader as rootLoader } from "../root";
import { cachedPage, loadOr404 } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { pageMeta } from "../lib/seo";
import { IconArrowRight, IconHourglass } from "../components/icons";
import { scrollBehavior } from "../lib/motion";
import { recordEngagement } from "../lib/engagement";
import { Capabilities } from "../features/chrono/Capabilities";
import { ChronicleAxis } from "../features/chrono/ChronicleAxis";
import { CivilizationGauges } from "../features/chrono/CivilizationGauges";
import { EraStrip } from "../features/chrono/EraStrip";
import { MomentList } from "../features/chrono/MomentList";
import { Observatory } from "../features/chrono/Observatory";
import { StageReadouts } from "../features/chrono/StageReadouts";
import { useDepthTunnel, useTunnelAllowed } from "../features/chrono/DepthTunnel";
import { distanceLabel, focusAt, nearbyPlates, plateOf, restingPicture, stepPicture, timeParam, tunnelPictures } from "../features/chrono/format";
import { atLabel, withAt } from "../features/chrono/at";
import { SubscribeCta } from "../features/subscribe/SubscribeCta";

function moment(search: string, now: number) {
  const raw = new URLSearchParams(search).get("t");
  const t = raw === null ? now : Number(raw);
  return Number.isFinite(t) ? Math.min(now + AXIS_FUTURE_YEARS, Math.max(BIG_BANG, t)) : now;
}

export { pageHeaders as headers } from "../lib/api.server";

const reuse = pageReuse<typeof loader>((url) => {
  const params = new URLSearchParams(url.search);
  const keep = new URLSearchParams();
  for (const name of ["t", "at"]) {
    const value = params.get(name);
    if (value !== null) keep.set(name, value);
  }
  const qs = keep.toString();
  return qs ? `${url.pathname}?${qs}` : url.pathname;
});

export const clientLoader = reuse.clientLoader;

export const shouldRevalidate: ShouldRevalidateFunction = (args) => {
  // Scrubbing ?t= along the timeline stays on this page without re-fetching the 45 KB chronicle payload.
  if (args.currentUrl.pathname === args.nextUrl.pathname && args.currentUrl.search !== args.nextUrl.search) return false;
  return reuse.shouldRevalidate(args);
};

export async function loader({ request }: Route.LoaderArgs) {
  if (!FEATURES.timeMachine) throw data({ message: "not_found" }, { status: 404 });
  const now = decimalYear(Date.now());
  const t = moment(new URL(request.url).search, now);
  const chronicle = await loadOr404<ChronicleResponse>("/api/site/chronicle", { request, signal: request.signal });
  return cachedPage(3600, { chronicle, now, t });
}

export function meta({ matches }: { matches?: Array<{ id: string; data?: unknown }> } = {}) {
  return pageMeta({ title: "加速史：从大爆炸到智能体时代的 AI 与文明时间线", description: "从大爆炸到此刻，再到公开的预测：拖动时间轴，看人类在每个时刻掌握了什么。", path: "/chronicle", image: "/og/pages/chronicle.png" }, localeFromMatches(matches ?? []));
}

type Panel = "gauges" | "nearby" | "eras";
const PANELS: Array<[Panel, string, string]> = [
  ["gauges", "文明读数", "civilization-gauges"],
  ["nearby", "此刻附近", "nearby-moments"],
  ["eras", "时代画卷", "era-strip"],
];

/** The scenes module's walk, one continuous world from a hearth to the monolith (modules/scenes). */
const WALK = MODULES.some((m) => m.name === "scenes");

export default function ChroniclePage() {
  const tx = useTranslate();
  const { chronicle, now, t: initialT } = useLoaderData<typeof loader>();
  const [t, setT] = useState(initialT);
  const [interacted, setInteracted] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const bounds = useRouteLoaderData<typeof rootLoader>("root")?.timeBounds;
  useEffect(() => { setT(moment(location.search, now)); }, [location.search, now]);
  const stage = useRef<HTMLDivElement>(null);
  const pictures = useMemo(() => tunnelPictures(chronicle.eras, chronicle.milestones), [chronicle]);
  // Between two pictures the observatory and the tunnel show the nearer one, its plate and its text; the
  // needle and the readouts stay at t. The arrow keys, the wheel and ‹ › step on from the picture in view.
  const resting = restingPicture(pictures, t, now);
  const at = pictures[resting]?.t ?? t;
  const era = eraAt(chronicle.eras, at);
  // An era's opening picture shows the era, not a milestone that happens to stand close by.
  const focus = resting < 0 ? focusAt(chronicle.milestones, t, now) : pictures[resting]!.milestone ?? null;
  const allowed = useTunnelAllowed();
  const tunnel = useDepthTunnel(stage, {
    allowed,
    pictures,
    progress: Math.max(0, resting),
    alt: era ? plateOf(era, focus).alt : "",
  });
  // Moving along the axis stays within one page view, so the page reports it itself: once on leaving the first
  // picture, once on reaching the sixth. Only moments the reader stopped on count, not those a drag passes over.
  const stoppedAt = restingPicture(pictures, moment(location.search, now), now);
  const seen = useRef(new Set<number>());
  useEffect(() => {
    if (seen.current.has(stoppedAt)) return;
    seen.current.add(stoppedAt);
    if (seen.current.size === 2) recordEngagement("chronicle_move");
    if (seen.current.size === 6) recordEngagement("chronicle_deep");
  }, [stoppedAt]);
  const commit = (next: number) => {
    const clamped = Math.min(now + AXIS_FUTURE_YEARS, Math.max(BIG_BANG, next));
    setInteracted(true);
    setT(clamped);
    navigate(`?t=${timeParam(clamped, now)}`, { replace: true, preventScrollReset: true });
  };
  const move = (next: number) => {
    setInteracted(true);
    setT(next);
  };

  // In the tunnel, wheeling directly over the framed plate flies to the next or previous picture;
  // scrolling anywhere else moves down the broadsheet page naturally.
  const step = useRef<(direction: -1 | 1) => void>(() => {});
  step.current = (direction) => commit(stepPicture(chronicle.eras, chronicle.milestones, at, direction));
  const running = tunnel.running;
  useEffect(() => {
    const element = stage.current;
    if (!running || !element) return;
    let sum = 0, lastAt = 0;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.timeStamp - lastAt > 300) sum = 0;
      lastAt = event.timeStamp;
      sum += event.deltaY;
      if (Math.abs(sum) < 120) return;
      step.current(sum > 0 ? 1 : -1);
      sum = 0;
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [running]);

  if (!era) return <p className="py-8 text-ink-3"><Text value="尚无时代数据。" /></p>;
  // ‹ › go from picture to picture, like the arrow keys and the wheel: every press is a flight.
  const previous = stepPicture(chronicle.eras, chronicle.milestones, at, -1);
  const following = stepPicture(chronicle.eras, chronicle.milestones, at, 1);
  const stopTitle = (stop: number) => focusAt(chronicle.milestones, stop, now)?.title ?? eraAt(chronicle.eras, stop)?.title;
  const date = yearToDate(t);
  const atNow = Math.abs(t - now) < 1 / 365;
  const scrollToSection = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
  const present = !!date && !!bounds && date >= bounds.today;
  const recorded = !!date && !!bounds?.earliest && date >= bounds.earliest && date < bounds.today;
  const links = [{ to: "/", label: tx("精选") }, { to: "/hot", label: tx("热点榜") }, { to: "/daily", label: tx("日报") }];
  const panels: Record<Panel, ReactNode> = {
    gauges: <CivilizationGauges metrics={chronicle.metrics} t={t} now={now} />,
    nearby: (
      <div className="chronicle-nearby">
        <MomentList milestones={chronicle.milestones} t={t} now={now} onCommit={commit} />
        <div className="space-y-8">
          <Capabilities milestones={chronicle.milestones} t={t} now={now} onCommit={commit} />
          {(recorded || present) && (
            <section className="chronicle-slice">
              <h2>
                <IconHourglass size={16} />
                {present ? tx("此刻的本站") : tx("这一天在本站")}
              </h2>
              <p>{present ? tx("时光机落在此刻：这就是现在的站点。") : tx("回到 {0}，看本站当天的样子。", atLabel(date!))}</p>
              <div className="chronicle-slice-links">
                {links.map((link) => (
                  <Link key={link.to} to={withAt(link.to, recorded ? date : null)} className="tap-scale min-h-11 lg:min-h-0">
                    {link.label}
                    <IconArrowRight size={13} />
                  </Link>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    ),
    eras: <EraStrip milestones={chronicle.milestones} eras={chronicle.eras} current={era.id} now={now} />,
  };
  const caption = focus?.art ? (focus.artStyle ?? era.artStyle) : era.artStyle;
  return (
    <div className="chronicle-page pb-8" data-page-light="day">
      <Observatory
        era={era}
        focus={focus}
        nearby={nearbyPlates(chronicle.eras, chronicle.milestones, at, now)}
        label={focus ? tx(timeLabel(focus.t, now, focus.precision, focus.date)) : tx(timeLabel(t, now))}
        distance={tx(distanceLabel(t, now))}
        flat={running}
        tunnelReady={tunnel.ready}
        stageRef={stage}
        caption={caption}
        action={WALK && (
          <Link to="/chronicle/walk" className="chronicle-walk tap-scale">
            <span className="chronicle-walk-label">{tx("走进去")}<span aria-hidden="true"> →</span></span>
            <span className="chronicle-walk-note hidden lg:inline">{tx("守火、种麦，走到今天的 AI 机房 · 约两分钟")}</span>
          </Link>
        )}
        readouts={<StageReadouts metrics={chronicle.metrics} t={t} now={now} />}
      />

      {/* The log chronometer docks directly beneath the sky header and stays within reach while reading. */}
      <section aria-label={tx("时间导航")} className="chronometer">
        <button type="button" className="chronometer-step is-previous tap-scale size-11 lg:size-[34px]" disabled={previous === at} onClick={() => commit(previous)} title={stopTitle(previous)} aria-label={tx("上一个里程碑")}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M10 3 5 8l5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
        <ChronicleAxis eras={chronicle.eras} milestones={chronicle.milestones} now={now} t={t} picture={at} onMove={move} onCommit={commit} />
        <button type="button" className="chronometer-step is-next tap-scale size-11 lg:size-[34px]" disabled={following === at} onClick={() => commit(following)} title={stopTitle(following)} aria-label={tx("下一个里程碑")}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m6 3 5 5-5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
        <div className="chronometer-controls">
          <div className="chronometer-jumps">
            {PANELS.map(([key, label, targetId]) => (
              <button key={key} type="button" className="min-h-11 lg:min-h-0" onClick={() => scrollToSection(targetId)}>
                <Text value={label} />
              </button>
            ))}
          </div>
          <p className={`chronometer-hint ${interacted ? "is-quiet" : ""}`} aria-hidden="true">
            <Text value="滚轮穿越 · 拖动定位 · ← → 逐幕切换" />
          </p>
          <button type="button" className="chronometer-now min-h-11 lg:min-h-0" data-at-now={atNow || undefined} tabIndex={atNow ? -1 : 0} onClick={() => commit(now)}>
            <Text value="回到现在" />
          </button>
        </div>
      </section>

      {/* Open broadsheet sections matching frontier and daily: gauges, nearby milestones & capabilities, and era plates. */}
      <div id="chronicle-layer" className="chronicle-layer">
        <div className="chronicle-layer-body">
          {PANELS.map(([key]) => <div key={key} className="chronicle-panel" data-panel={key}>{panels[key]}</div>)}
        </div>
      </div>

      <div className="chronicle-below">
        <p className="text-[12px] leading-relaxed text-ink-4"><Text value="数据在 industry/chronicle/，每条都附出处；指标在两个有来源的数据点之间按对数插值；预测包含机构、社区观点与注明提出者的本站情景推演，年份不是确定的实现日期。配图由 AI 按各时代的画风绘制。" /></p>
        <SubscribeCta source="chronicle_inline" sample={{ to: "/daily" }} sticky />
      </div>
    </div>
  );
}
