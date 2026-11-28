// A page's observation deck: the dark band under the site's top bar, an illustration plate behind it
// with a heat glow, then the page's kicker, title and description, an optional instrument on the right
// (the time-machine dial, a meter) and an optional row below (tabs, figures). Dark in either theme.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMotionAllowed } from "../../features/motion/preferences";
import { artSizes, artSrcSet, artUrl } from "../../features/chrono/art";
import { DailyArtImage, dailyArtStyle, useDailyArt } from "../../features/art/DailyArt";
import { dailyArtForDate } from "@aihot/site/daily-art";

const DAILY_ART_REPLACES = new Set(["masthead-press", "hot", "topics", "ambient-engine-room", "home-intelligence", "cat-models", "cat-industry", "cat-opinion", "first-party", "product-prototype-lab"]);

/**
 * The page's width (the window's, less any scrollbar) as --page-width on <html>, for the deck's full-bleed
 * margins. 100vw would include the scrollbar in some browsers and not in others (with
 * `scrollbar-gutter: stable`), leaving the band and its text half a scrollbar off the top bar; clientWidth
 * never counts it. Runs at the start of <body> and follows every change of width.
 */
export const DECK_BLEED_SCRIPT = `(function(){var d=document.documentElement;function s(){d.style.setProperty('--page-width',d.clientWidth+'px')}s();if(window.ResizeObserver)new ResizeObserver(s).observe(d);else window.addEventListener('resize',s)})();`;

/** An illustration under /media/art/ (at 800 and 1600), fading in; a missing one leaves the dark band. */
export function Plate({ src, alt = "", className, highResolution = false, sizes }: { src: string; alt?: string; className: string; sizes?: string; highResolution?: boolean }) {
  const image = useRef<HTMLImageElement>(null);
  const [broken, setBroken] = useState(false);
  const [aspect, setAspect] = useState(1.5);
  const allowed = useMotionAllowed();
  useEffect(() => {
    const loaded = image.current;
    if (!loaded?.complete) return;
    if (loaded.naturalWidth === 0) setBroken(true);
    else if (highResolution && loaded.naturalHeight) setAspect(loaded.naturalWidth / loaded.naturalHeight);
  }, [src, highResolution]);
  if (broken) return <div className={`${className} is-empty`} aria-hidden="true" />;
  return (
    <img
      ref={image}
      src={highResolution ? artUrl(src, 1600) : `${src}-1600.webp`}
      srcSet={highResolution ? artSrcSet(src) : `${src}-800.webp 800w, ${src}-1600.webp 1600w`}
      sizes={sizes ?? (highResolution ? artSizes(aspect) : "100vw")}
      alt={alt}
      fetchPriority="high"
      decoding="async"
      onLoad={(event) => {
        const loaded = event.currentTarget;
        if (highResolution && loaded.naturalHeight) setAspect(loaded.naturalWidth / loaded.naturalHeight);
      }}
      onError={() => setBroken(true)}
      className={`${className} ${allowed ? "motion-allowed" : ""}`}
    />
  );
}

export function Deck({ art, label, heading, kicker, title, titleId, description, aside, children, compact = false, night = false, dailyArt = true, editionDate }: {
  /** Path under /media/art/ without the width suffix: "hot", "epochs/agents-workflow". */
  art?: string;
  /** The band's accessible name (the page's name). */
  label: string;
  /** The page's h1 when the title is display copy rather than the page's name (the front page's line). */
  heading?: ReactNode;
  kicker?: ReactNode;
  title: ReactNode;
  /** An anchor on the title (a report's skip target). */
  titleId?: string;
  description?: ReactNode;
  aside?: ReactNode;
  children?: ReactNode;
  /** A slim band for reading pages and small pages. */
  compact?: boolean;
  /** A dark plate (a night sky): a lighter shade from the side instead of from below, so it still shows. */
  night?: boolean;
  /** Content-specific decks keep their own illustration and palette. */
  dailyArt?: boolean;
  /** A dated daily keeps the artwork readers received with that issue. */
  editionDate?: string;
}) {
  const day = useDailyArt();
  const edition = editionDate ? { date: editionDate, theme: dailyArtForDate(editionDate) } : day;
  const daily = dailyArt && edition && (!art || DAILY_ART_REPLACES.has(art)) ? edition : null;
  return (
    <section className={`deck ${compact ? "is-compact" : ""} ${night && !daily ? "is-night" : ""} ${daily ? "is-daily-art" : ""}`}
      data-daily-art={daily?.theme.id} data-daily-art-date={daily?.date} style={daily ? dailyArtStyle(daily.theme) : undefined} aria-label={label}>
      {daily ? <DailyArtImage theme={daily.theme} className="deck-plate" /> : art && <Plate key={art} src={`/media/art/${art}`} className="deck-plate" />}
      <div className="deck-shade" aria-hidden="true" />
      <div className="deck-inner">
        <div className="deck-row">
          <div className="deck-copy">
            {heading && <h1 className="deck-heading">{heading}</h1>}
            {kicker && <div className="deck-kicker">{kicker}</div>}
            {heading ? <p id={titleId} className="deck-title">{title}</p> : <h1 id={titleId} className="deck-title">{title}</h1>}
            {description && <div className="deck-desc">{description}</div>}
          </div>
          {aside && <div className="deck-aside">{aside}</div>}
        </div>
        {children && <div className="deck-foot">{children}</div>}
      </div>
    </section>
  );
}
