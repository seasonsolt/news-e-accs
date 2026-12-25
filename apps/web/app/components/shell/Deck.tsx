// A page's head under the site's top bar. By default it uses a clean atmospheric sky gradient (no photo,
// compact above-the-fold height) so lists, rankings and tools start high; editorial/narrative pages (reports,
// stories, subscribe) pass `wheat` to stand over the wheat-field photograph. The light it names sets the
// page's colour palette (features/sky/light.css).
import type { ReactNode } from "react";
import { useAt } from "../../features/chrono/at";
import type { PageLight } from "../../features/sky/light.ts";
import { SkyPlate } from "../../features/sky/SkyPlate";
import "../../features/sky/sky-nav.css";

/**
 * The page's width (the window's, less any scrollbar) as --page-width on <html>, for the deck's full-bleed
 * margins. 100vw would include the scrollbar in some browsers and not in others (with
 * `scrollbar-gutter: stable`), leaving the band and its text half a scrollbar off the top bar; clientWidth
 * never counts it. Runs at the start of <body> and follows every change of width.
 */
export const DECK_BLEED_SCRIPT = `(function(){var d=document.documentElement;function s(){d.style.setProperty('--page-width',d.clientWidth+'px')}s();if(window.ResizeObserver)new ResizeObserver(s).observe(d);else window.addEventListener('resize',s)})();`;

export function Deck({ light = "day", wheat = false, label, kicker, title, titleId, description, aside, children, compact = false, headline = false, mobileCompact = false, mobileHideDescription = false }: {
  /** The light the page stands in. */
  light?: PageLight;
  /** Whether to show the wheat-field photograph (reserved for reports, stories and subscribe). */
  wheat?: boolean;
  /** The band's accessible name (the page's name). */
  label: string;
  kicker?: ReactNode;
  title: ReactNode;
  /** An anchor on the title (a report's skip target). */
  titleId?: string;
  description?: ReactNode;
  aside?: ReactNode;
  children?: ReactNode;
  /** A smaller title for reading pages and small pages. */
  compact?: boolean;
  /** The title is a story's own headline: longer than a page's name, so one step smaller on phones. */
  headline?: boolean;
  /** Tighter vertical spacing on mobile (<961px) while keeping desktop unchanged. */
  mobileCompact?: boolean;
  /** Hide the description below lg so mobile screens open faster into primary content. */
  mobileHideDescription?: boolean;
}) {
  const past = useAt();
  return (
    <section
      className={`deck sky-head ${wheat ? "is-wheat" : "is-plain"} ${compact ? "is-compact" : ""} ${headline ? "is-headline" : ""} ${mobileCompact ? "is-mobile-compact" : ""} ${mobileHideDescription ? "is-mobile-hide-desc" : ""}`}
      data-page-light={light}
      data-at={past ? "" : undefined}
      aria-label={label}
    >
      {wheat && (
        <div className="deck-sky" aria-hidden="true"><SkyPlate light={light} sizes="(max-width: 960px) 100vw, max(100vw, 640px)" /></div>
      )}
      <div className="deck-inner">
        <div className="deck-row">
          <div className="deck-copy">
            {kicker && <div className="deck-kicker">{kicker}</div>}
            <h1 id={titleId} className="deck-title">{title}</h1>
            {description && <div className="deck-desc">{description}</div>}
          </div>
          {aside && <div className="deck-aside">{aside}</div>}
        </div>
        {children && <div className="deck-foot">{children}</div>}
      </div>
    </section>
  );
}
