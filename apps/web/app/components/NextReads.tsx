import type { NextReads as Reads } from "@aihot/contracts/site";
import { FEATURES } from "@aihot/industry/features";
import { SITE } from "@aihot/site";
import { MODULES } from "@aihot/site/modules";
import { Link } from "../lib/navigation";
import { Text, useTranslate } from "../lib/i18n";
import { inNav } from "./shell/nav";
import { IconArrowUpRight, IconChevronRight } from "./icons";
import { editionGuideLinks, readingLinks, type ReadingLink } from "./next-reads";

export function NextReads({ reads, related = [], currentStory = null, className = "mt-7", plain = false }: {
  reads: Reads | null;
  related?: ReadingLink[];
  currentStory?: string | null;
  className?: string;
  /** One list without the framed first link, for a page whose way on is elsewhere (a story's next sky). */
  plain?: boolean;
}) {
  const links = readingLinks(reads ? { daily: inNav("/daily") ? reads.daily : null, hot: inNav("/hot") ? reads.hot : [] } : null, related, currentStory);
  if (!links[0]) return null;
  if (plain) return (
    <section aria-labelledby="next-reads" className="next-plain">
      <h2 id="next-reads"><Text value="接下来读什么" /></h2>
      <ul>{links.map((link) => <li key={link.to}><Link viewTransition to={link.to}><span><Text value={link.label} /></span>{link.title}</Link></li>)}</ul>
    </section>
  );
  const [primary, ...more] = links;
  return (
    <section aria-labelledby="next-reads" className={className}>
      <h2 id="next-reads" className="mb-2 text-[13px] font-semibold text-ink-3"><Text value="接下来读什么" /></h2>
      <Link viewTransition to={primary.to} className="group flex items-center gap-4 rounded-card border border-accent/30 bg-surface px-5 py-4 transition-colors hover:border-accent">
        <span className="min-w-0 flex-1">
          <span className="block text-[12px] font-semibold text-accent"><Text value={primary.label} /></span>
          <span className="mt-1 block text-[18px] font-semibold leading-relaxed text-ink">{primary.title}</span>
        </span>
        <IconChevronRight size={18} className="shrink-0 text-accent" />
      </Link>
      {more.length > 0 && <ul className="mt-2 divide-y divide-line-soft">
        {more.map((link) => <li key={link.to}>
          <Link viewTransition to={link.to} className="group tap-row -mx-2 flex min-h-11 items-center gap-3 rounded-tile px-2 py-3 text-[14px] lg:mx-0 lg:min-h-0 lg:items-baseline lg:px-0 lg:py-2.5">
            <span className="shrink-0 text-[12px] text-ink-4"><Text value={link.label} /></span>
            <span className="min-w-0 text-ink-2 group-hover:text-accent">{link.title}</span>
          </Link>
        </li>)}
      </ul>}
    </section>
  );
}

/**
 * Quiet broadsheet footer guide on /items/:id and /story/:id so readers arriving from external links
 * discover the front page, today's 24-hour daily, the Chronicle, and the latest signed essay.
 */
export function EditionGuide({ reads, variant, className = "" }: {
  reads: Reads | null;
  variant: "item" | "story";
  className?: string;
}) {
  const tx = useTranslate();
  const links = editionGuideLinks(reads, {
    hasDaily: inNav("/daily"),
    hasChronicle: FEATURES.timeMachine && inNav("/chronicle"),
    hasEssays: MODULES.some((m) => m.name === "essays"),
  });
  if (!links.length) return null;
  if (variant === "item") {
    return (
      <nav aria-label={tx("继续探索")} data-edition-guide className={`item-guide ${className}`.trim()}>
        <h2>{tx("探索 {0}", SITE.name)}</h2>
        <ul>
          {links.map((link) => (
            <li key={link.to}>
              <Link viewTransition to={link.to}>
                <span><Text value={link.kicker} /></span>
                <strong>{link.literal ? link.title : tx(link.title)}</strong>
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    );
  }
  return (
    <nav aria-label={tx("继续探索")} data-edition-guide className={`border-t border-line pt-6 ${className}`.trim()}>
      <p className="text-[12px] font-semibold tracking-[0.08em] text-ink-4">{tx("探索 {0}", SITE.name)}</p>
      <ul className="mt-3 grid grid-cols-1 gap-x-8 gap-y-4 sm:grid-cols-2">
        {links.map((link) => (
          <li key={link.to} className="min-w-0 border-t border-line-soft pt-3 sm:border-t-0 sm:pt-0">
            <Link viewTransition to={link.to} className="group tap-row -mx-2 flex min-h-11 flex-col justify-center rounded-tile px-2 py-1.5 lg:mx-0 lg:block lg:min-h-0 lg:p-0">
              <span className="inline-flex items-center gap-1 text-[12px] font-medium text-ink-4">
                <Text value={link.kicker} />
                <IconArrowUpRight size={12} className="opacity-60 transition-transform duration-150 group-hover:-translate-y-px group-hover:translate-x-px group-hover:text-accent group-hover:opacity-100" />
              </span>
              <span className="mt-0.5 block text-[16px] font-[620] leading-snug text-ink transition-colors group-hover:text-accent lg:text-[15px]">
                {link.literal ? link.title : tx(link.title)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
