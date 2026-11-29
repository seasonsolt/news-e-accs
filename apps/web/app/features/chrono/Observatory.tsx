import { featuredProduct } from "@aihot/industry/products";
import type { ReactNode } from "react";
import { Link } from "../../lib/navigation";
import { Text, useTranslate } from "../../lib/i18n";
// The observation deck: the era's plate fills a dark stage and the moment is read out large over it; the
// chronometer docks along its foot. Standing on a milestone that has its own plate (drawn in the look of
// that very year), the deck shows that plate and that event instead. Dark in either theme: an instrument.
// On a desktop the plate is the tunnel's (DepthTunnel.tsx) once it is drawn; elsewhere DepthLayer moves the plate.
import type { ChronicleEra, ChronicleMilestone } from "@aihot/contracts/chronicle";
import { Plate } from "../../components/shell/Deck";
import { DepthLayer } from "./DepthLayer";
import { plateOf } from "./format";

/** "138亿年前" → ["", "138", "亿年前"]; "公元前3201年" → ["公元前", "3201", "年"]; a date keeps its tail. */
function splitLabel(label: string): [string, string, string] {
  const m = /^(\D*)(\d[\d.]*)(.*)$/.exec(label);
  return m ? [m[1]!, m[2]!, m[3]!] : ["", label, ""];
}

export function Observatory({ era, focus, nearby, label, distance, flat, tools, action }: {
  era: ChronicleEra;
  focus: ChronicleMilestone | null;
  nearby: string[];
  label: string;
  distance: string;
  /** The tunnel draws the plate instead: no DepthLayer. */
  flat: boolean;
  /** Buttons in the deck's top corner, before the featured product's. */
  tools?: ReactNode;
  /** The deck's call to action, under the moment it reads out. */
  action?: ReactNode;
}) {
  const tx = useTranslate();
  const [lead, figure, tail] = splitLabel(label);
  const moment = focus?.art ? focus : null;
  const plate = plateOf(era, focus);
  return (
    <section id="observatory" className={`observatory ${era.forecast ? "is-forecast" : ""}`} aria-label={tx("观测舱")}>
      <Plate key={plate.key} src={plate.src} alt={plate.alt} className="observatory-plate" highResolution />
      {/* Kept mounted across plates: it flies from one to the next. */}
      {!flat && <DepthLayer src={plate.src} at={plate.at} nearby={nearby} />}
      <div className="observatory-shade" aria-hidden="true" />
      <div className="observatory-tools">
        {tools}
        {featuredProduct()?.url && <Link to={featuredProduct()!.url!} className="observatory-wallpaper"><Text value="设为 4K 壁纸 →" /></Link>}
      </div>
      <header className="observatory-readout">
        <div key={plate.key} className="observatory-readout-copy">
          <p className="observatory-kicker">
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
          <p className="observatory-summary">{moment ? moment.detail : era.summary}</p>
        </div>
        {action}
      </header>
    </section>
  );
}
