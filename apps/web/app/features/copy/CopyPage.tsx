import { Link } from "../../lib/navigation";
import { useLocale, useTranslate } from "../../lib/i18n";
import type { ReactNode } from "react";

import type { CopyDocument, RenderedCopy } from "../../lib/markdown";
import { IconChevronDown } from "../../components/icons";
import { ArticleLayout, RailSection } from "../../components/ui/Page";
import { Deck } from "../../components/shell/Deck";

/**
 * Legal and policy pages, read like articles: the document on the page in one column, its facts in the
 * left rail and its outline in the right (phones get the facts above the text and no outline).
 */
export function CopyPage({ doc, rendered, eyebrow, footer, aside }: { doc: CopyDocument; rendered: RenderedCopy; eyebrow?: ReactNode; footer?: ReactNode; aside?: ReactNode }) {
  const tx = useTranslate();
  const locale = useLocale();
  const facts = (["版本", "生效日期", "运营主体", "联系方式", "备案号"] as const).filter((k) => doc.meta[k]);
  const info = facts.length > 0 && (
    <RailSection title={tx("文档信息")}>
      <dl className="space-y-2 text-[13px]">
        {facts.map((k) => (
          <div key={k}>
            <dt className="text-ink-4">{tx(k)}</dt>
            <dd className="mt-0.5 text-ink-2">{doc.meta[k]}</dd>
          </div>
        ))}
      </dl>
    </RailSection>
  );
  const outline = rendered.outline.length > 2 && (
    <RailSection title={tx("目录")}>
      <nav aria-label={tx("目录")}>
        <ol className="-ml-px space-y-0.5 border-l border-line">
          {rendered.outline.map((o) => (
            <li key={o.id}>
              <a href={`#${o.id}`} className="-ml-px block border-l border-transparent py-1 pl-3 text-[13px] leading-snug text-ink-3 transition-colors hover:border-accent hover:text-ink">
                {o.text}
              </a>
            </li>
          ))}
        </ol>
      </nav>
    </RailSection>
  );
  return (
    <>
    <Deck compact label={tx(doc.title)} kicker={eyebrow} title={tx(doc.title)} description={doc.intro || undefined} />
    {locale === "en" && <p className="mt-4 text-[13px] text-ink-3" lang="en">This document is available in Chinese. An English version has not been published.</p>}
    <div className="h-6" />
    <ArticleLayout
      left={info}
      right={
        <>
          <div className="space-y-8 2xl:hidden">{info}</div>
          {outline}
        </>
      }
    >
      <article className="pb-14">
        {facts.length > 0 && (
          <dl className="grid grid-cols-1 border-y border-line text-[13px] sm:grid-cols-2 lg:hidden">
            {facts.map((k) => (
              <div key={k} className="flex gap-4 border-b border-line-soft py-2.5 last:border-b-0 sm:[&:nth-last-child(-n+2)]:border-b-0">
                <dt className="w-16 shrink-0 text-ink-4">{tx(k)}</dt>
                <dd className="min-w-0 text-ink-2">{doc.meta[k]}</dd>
              </div>
            ))}
          </dl>
        )}
        {rendered.outline.length > 2 && (
          <details className="disclosure group mt-5 rounded-card border border-line bg-surface lg:hidden">
            <summary className="flex min-h-11 items-center justify-between gap-3 px-4 py-2.5 text-[14px] font-semibold text-ink">
              <span>{tx("目录")}</span>
              <IconChevronDown size={16} className="shrink-0 text-ink-4 transition-transform duration-200 group-open:rotate-180" />
            </summary>
            <nav aria-label={tx("目录")} className="border-t border-line-soft px-2 py-1.5">
              <ol className="divide-y divide-line-soft">
                {rendered.outline.map((o) => (
                  <li key={o.id}>
                    <a href={`#${o.id}`} className="tap-row flex min-h-11 items-center rounded-control px-2.5 py-2 text-[14px] leading-snug text-ink-2 active:bg-bg-sunk">
                      {o.text}
                    </a>
                  </li>
                ))}
              </ol>
            </nav>
          </details>
        )}
        <div className="prose prose-compact mt-6 lg:mt-8" lang="zh-CN" dangerouslySetInnerHTML={{ __html: rendered.html }} />
        {footer && <div className="mt-12 border-t border-line pt-5 text-[13px] text-ink-3">{footer}</div>}
      </article>
    </ArticleLayout>
    </>
  );
}

export function LegalFooterLinks({ links, note }: { links: Array<{ to: string; label: string; id?: string }>; note?: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {links.map((l) => (
        <Link key={l.to} id={l.id} to={l.to} className="inline-flex min-h-11 items-center text-accent hover:underline lg:min-h-0">{l.label}</Link>
      ))}
      {note && <span className="text-ink-4">{note}</span>}
    </div>
  );
}
