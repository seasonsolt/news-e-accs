// The latest signed essays in the front page's editorial rail: the newest with its full 16:9 cover,
// followed by the next two in a tight hairline list. Covers tilt slightly with the pointer like prints.
import { useEffect, useRef } from "react";
import { beijingDate } from "@aihot/contracts/time";
import { IntentLink } from "../../components/ui/IntentLink";
import { monthDay } from "../../lib/format";
import { useTranslate } from "../../lib/i18n";
import { hasFinePointer, useMotionAllowed } from "../motion/preferences";

/** What the front page reads of the essays module's list (modules/essays/contracts.ts PublicEssayList). */
export interface EssayCard { slug: string; path: string; kind?: "essay" | "contributed"; title: string; dek: string; cover: { src: string; width: number; height: number; alt: string }; series?: { slug: string; title: string; order?: number } | null; publishedAt: string }

function useTilt() {
  const ref = useRef<HTMLSpanElement>(null);
  const allowed = useMotionAllowed();
  useEffect(() => {
    const cover = ref.current, link = cover?.closest("a");
    if (!cover || !link || !allowed || !hasFinePointer()) return;
    let x = 0, y = 0, vx = 0, vy = 0, tx = 0, ty = 0, frame = 0;
    const step = () => {
      vx = (vx + (tx - x) * 0.09) * 0.8; vy = (vy + (ty - y) * 0.09) * 0.8;
      x += vx; y += vy;
      cover.style.setProperty("--ry", `${x.toFixed(2)}deg`);
      cover.style.setProperty("--rx", `${y.toFixed(2)}deg`);
      frame = Math.abs(vx) + Math.abs(vy) + Math.abs(tx - x) + Math.abs(ty - y) > 0.01 ? requestAnimationFrame(step) : 0;
    };
    const aim = (nx: number, ny: number) => { tx = nx; ty = ny; if (!frame) frame = requestAnimationFrame(step); };
    const move = (event: PointerEvent) => {
      const box = link.getBoundingClientRect();
      aim(((event.clientX - box.left) / box.width - 0.5) * 9, -((event.clientY - box.top) / box.height - 0.5) * 7);
    };
    const leave = () => aim(0, 0);
    link.addEventListener("pointermove", move);
    link.addEventListener("pointerleave", leave);
    return () => {
      link.removeEventListener("pointermove", move);
      link.removeEventListener("pointerleave", leave);
      cancelAnimationFrame(frame);
      cover.removeAttribute("style");
    };
  }, [allowed]);
  return ref;
}

function LeadEssay({ essay }: { essay: EssayCard }) {
  const tx = useTranslate();
  const cover = useTilt();
  const label = [essay.kind === "contributed" ? tx("笔者来稿") : null, essay.series ? `${essay.series.title}${essay.series.order !== undefined ? ` #${essay.series.order}` : ""}` : null].filter(Boolean).join(" · ");
  const dateLabel = essay.publishedAt ? tx(monthDay(beijingDate(essay.publishedAt))) : null;
  const mobileMeta = [label || null, dateLabel].filter(Boolean).join(" · ");
  return (
    <li>
      <IntentLink viewTransition to={`/essays/${essay.slug}`} className="tap-scale group block pb-5 lg:pb-4">
        <span ref={cover} className="essay-print"><img src={essay.cover.src} width={essay.cover.width} height={essay.cover.height} alt={essay.cover.alt} loading="lazy" decoding="async" /></span>
        {label && <p className="mt-3 hidden text-[12px] font-medium text-accent lg:block">{label}</p>}
        <h3 className="mt-3 line-clamp-2 text-[17px] font-bold leading-[1.42] tracking-[-0.014em] text-ink transition-colors group-hover:text-accent lg:mt-1.5 lg:line-clamp-none lg:text-[18px]">{essay.title}</h3>
        {mobileMeta && <p className="mt-1.5 truncate text-[12px] text-ink-4 lg:hidden" suppressHydrationWarning>{mobileMeta}</p>}
      </IntentLink>
    </li>
  );
}

function OtherEssay({ essay }: { essay: EssayCard }) {
  const tx = useTranslate();
  const label = [essay.kind === "contributed" ? tx("笔者来稿") : null, essay.series ? `${essay.series.title}${essay.series.order !== undefined ? ` #${essay.series.order}` : ""}` : null].filter(Boolean).join(" · ");
  const dateLabel = essay.publishedAt ? tx(monthDay(beijingDate(essay.publishedAt))) : null;
  const mobileMeta = [label || null, dateLabel].filter(Boolean).join(" · ");
  return (
    <li className="border-t border-line-soft">
      <IntentLink viewTransition to={`/essays/${essay.slug}`} className="tap-row -mx-2 grid grid-cols-[72px_minmax(0,1fr)] items-start gap-3 rounded-tile px-2 py-4 lg:mx-0 lg:px-0 lg:py-3.5 group">
        <img src={essay.cover.src} width={essay.cover.width} height={essay.cover.height} alt={essay.cover.alt} loading="lazy" decoding="async" className="aspect-[16/10] w-full rounded-mark object-cover" />
        <span className="min-w-0">
          {label && <span className="hidden text-[12px] text-ink-4 lg:block">{label}</span>}
          <span className="line-clamp-2 block text-[15px] font-semibold leading-[1.46] text-ink transition-colors group-hover:text-accent lg:mt-0.5 lg:text-[14px] lg:leading-[1.48]">{essay.title}</span>
          {mobileMeta && <span className="mt-1.5 block truncate text-[12px] text-ink-4 lg:hidden" suppressHydrationWarning>{mobileMeta}</span>}
        </span>
      </IntentLink>
    </li>
  );
}

export function HomeEssays({ essays }: { essays: EssayCard[] }) {
  const tx = useTranslate();
  const [first, ...rest] = essays;
  if (!first) return null;
  return (
    <section className="home-essays mobile-card" aria-labelledby="home-essays-title">
      <div className="flex items-baseline justify-between gap-4 border-b border-line pb-2.5">
        <h2 id="home-essays-title" className="text-[14px] font-semibold tracking-[0.04em] text-ink">{tx("最新长文")}</h2>
        <IntentLink to="/essays" className="-my-2.5 inline-flex min-h-11 items-center whitespace-nowrap text-[13px] text-ink-3 transition-colors hover:text-accent lg:my-0 lg:min-h-0">{tx("全部长文")} →</IntentLink>
      </div>
      <ul className="mt-4">
        <LeadEssay essay={first} />
        {rest.map((essay) => <OtherEssay key={essay.slug} essay={essay} />)}
      </ul>
    </section>
  );
}
