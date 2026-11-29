import { Text } from "../../lib/i18n";
// The post an X item quotes, as X shows it under the post: who wrote it, what they said and a way to
// it. The item's own text and translation often only make sense next to it.
import type { QuotedPostView, XPostView } from "@aihot/contracts/site";
import { shortAddresses } from "@aihot/contracts/addresses";
import { IconArrowUpRight, IconChevronDown } from "../../components/icons";
import { outboundLink } from "../../lib/engagement";

function Author({ quoted }: { quoted: Pick<QuotedPostView, "authorName" | "handle"> }) {
  return (
    <>
      <span className="text-[11.5px] font-medium tracking-[0.04em] text-ink-4"><Text value="引用" /></span>
      <span className="font-semibold text-ink">{quoted.authorName || `@${quoted.handle}`}</span>
      {quoted.authorName && quoted.handle && <span className="mono text-[12px] text-ink-4">@{quoted.handle}</span>}
    </>
  );
}

/**
 * Item page: the whole quoted post, in Chinese with the original a tap away (the original view shows the
 * original), set as the post's own text is: paragraphs, lists, addresses as short links.
 */
export function QuotedPost({ quoted, original = false }: { quoted: QuotedPostView; original?: boolean }) {
  const zh = original ? null : quoted.translationHtml;
  return (
    <figure className="mt-7 rounded-card border border-line border-l-[3px] border-l-accent/55 bg-surface px-4 py-4 shadow-[var(--shadow-card)] sm:px-5">
      <figcaption className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[13px]">
        <Author quoted={quoted} />
      </figcaption>
      <blockquote className="prose prose-quote mt-2.5" dangerouslySetInnerHTML={{ __html: zh ?? quoted.html }} />
      {zh && (
        <details className="disclosure group mt-3 border-t border-line-soft pt-2.5 text-[13px] text-ink-4">
          <summary className="inline-flex items-center gap-1 select-none font-medium text-ink-3 transition-colors hover:text-ink">
            <Text value="原文" />
            <IconChevronDown size={13} className="transition-transform duration-200 ease-[var(--spring-snappy)] group-open:rotate-180" />
          </summary>
          <div className="prose prose-quote-original mt-2" dangerouslySetInnerHTML={{ __html: quoted.html }} />
        </details>
      )}
      {quoted.url && (
        <div className="mt-3 border-t border-line-soft pt-2.5">
          <a href={quoted.url} target="_blank" rel="noopener noreferrer" {...outboundLink(quoted.url)} className="group inline-flex items-center gap-1 text-[12.5px] font-medium text-accent transition-colors hover:text-accent-ink">
            <Text value="在 X 查看被引用的帖子" />
            <IconArrowUpRight size={13} className="transition-transform duration-200 ease-[var(--spring-snappy)] group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
          </a>
        </div>
      )}
    </figure>
  );
}

/** Feed card: who is quoted and the start of what they said, addresses short (the card itself opens the item). */
export function QuotedLine({ quoted }: { quoted: Omit<NonNullable<XPostView["quoted"]>, "url"> }) {
  return (
    <div className="mt-2.5 rounded-tile border border-line-soft border-l-2 border-l-line-strong bg-bg-sunk/45 px-3 py-2 text-[13px] leading-[1.6]">
      <div className="flex flex-wrap items-baseline gap-x-1.5">
        <Author quoted={quoted} />
      </div>
      <p className="mt-0.5 line-clamp-2 text-ink-3">{shortAddresses(quoted.translation ?? quoted.text)}</p>
    </div>
  );
}
