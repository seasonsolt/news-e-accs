import { featuredProduct } from "@aihot/industry/products";
import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { Link } from "../../lib/navigation";
import { Text, useTranslate } from "../../lib/i18n";
// The observation head: the selected moment set in the site's broadsheet sky beside its framed era plate.
// On a desktop with motion allowed, the frame runs the depth tunnel (DepthTunnel.tsx); elsewhere it keeps
// the plate and subtle depth parallax (DepthLayer).
import type { ChronicleEra, ChronicleMilestone } from "@aihot/contracts/chronicle";
import { Plate } from "./Plate";
import { DepthLayer } from "./DepthLayer";
import { plateOf } from "./format";

/** "138亿年前" → ["", "138", "亿年前"]; "公元前3201年" → ["公元前", "3201", "年"]; a date keeps its tail. */
function splitLabel(label: string): [string, string, string] {
  const m = /^(\D*)(\d[\d.]*)(.*)$/.exec(label);
  return m ? [m[1]!, m[2]!, m[3]!] : ["", label, ""];
}

export function Observatory({ era, focus, nearby, label, distance, flat, tunnelReady, stageRef, caption, action, readouts }: {
  era: ChronicleEra;
  focus: ChronicleMilestone | null;
  nearby: string[];
  label: string;
  distance: string;
  /** The tunnel draws the plate instead: no DepthLayer. */
  flat: boolean;
  /** True once the tunnel canvas has drawn its first plate. */
  tunnelReady: boolean;
  /** Mount target for the desktop depth tunnel inside the framed plate. */
  stageRef: RefObject<HTMLDivElement | null>;
  /** Art style caption shown beneath the plate. */
  caption: string;
  /** The deck's call to action, under the moment it reads out. */
  action?: ReactNode;
  /** Live civilization readouts strip rendered along the foot of the sky header. */
  readouts?: ReactNode;
}) {
  const tx = useTranslate();
  const [lead, figure, tail] = splitLabel(label);
  const moment = focus?.art ? focus : null;
  const plate = plateOf(era, focus);
  const wallpaper = featuredProduct()?.url;
  const summary = moment ? moment.detail : era.summary;
  const [expanded, setExpanded] = useState(false);
  useEffect(() => setExpanded(false), [plate.key]);
  return (
    <section id="observatory" className={`observatory sky-head ${era.forecast ? "is-forecast" : ""}`} aria-label={tx("观测舱")}>
      <div className="observatory-inner">
        <div className="observatory-grid">
          <header className="observatory-readout">
            <div key={plate.key} className="observatory-readout-copy">
              <p className="observatory-kicker">
                <span><Text value="加速史" /></span>
                <span aria-hidden="true">·</span>
                <span className="observatory-distance">{distance}</span>
                {moment && <span className="observatory-chip">{era.title}</span>}
                {era.forecast && <span className="observatory-forecast"><Text value="推测" /></span>}
              </p>
              <h1 className="observatory-time">
                {lead && <span className="observatory-time-unit">{lead}</span>}
                <span className="observatory-time-figure">{figure}</span>
                {tail && <span className="observatory-time-unit">{tail}</span>}
              </h1>
              <h2 className="observatory-era">{moment ? moment.title : era.title}</h2>
              <p className={`observatory-summary ${expanded ? "" : "max-lg:line-clamp-3"}`}>{summary}</p>
              {summary.length > 85 && (
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setExpanded((v) => !v)}
                  className="inline-flex min-h-11 -my-2 items-center text-[13px] font-medium text-accent lg:hidden"
                >
                  {expanded ? tx("收起") : tx("展开")}
                </button>
              )}
            </div>
            {action}
          </header>

          <figure className="observatory-media">
            <div ref={stageRef} className={`observatory-frame ${tunnelReady ? "has-tunnel" : ""}`}>
              <Plate key={plate.key} src={plate.src} alt={plate.alt} className="observatory-plate" highResolution />
              {/* Kept mounted across plates: it flies from one to the next. */}
              {!flat && <DepthLayer src={plate.src} at={plate.at} nearby={nearby} />}
            </div>
            <figcaption className="observatory-caption">
              <span><Text value="画风 ·" /> {caption}</span>
              {wallpaper && <Link to={wallpaper} className="observatory-wallpaper inline-flex min-h-11 items-center lg:min-h-0"><Text value="设为 4K 壁纸 →" /></Link>}
            </figcaption>
          </figure>
        </div>
        {readouts}
      </div>
    </section>
  );
}
