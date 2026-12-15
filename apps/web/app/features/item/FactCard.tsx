import { useState, type ReactNode } from "react";
import type { SiteItemDetail } from "@aihot/contracts/site";
import { IconChevronDown } from "../../components/icons";
import { Text, useLocale, useTranslate } from "../../lib/i18n";
import { RichInline } from "./StoryBrief";

type Fact = NonNullable<SiteItemDetail["fact"]>;

/**
 * The fact analysis structured for this report: who, what they did, when, and one sentence of the
 * report's own words. The fact's words are not translated, so "what they did" shows only in the edition
 * of their own language; names, the date and the quotation read the same in either.
 */
export function FactCard({ fact }: { fact: Fact }) {
  const tx = useTranslate();
  const locale = useLocale();
  const did = fact.language === locale ? [fact.action, fact.object].filter(Boolean).join(fact.language === "zh" ? "" : " ") : "";
  const date = fact.occurredAt?.slice(0, 10);
  const rows: Array<{ label: string; value: ReactNode; emphasis?: boolean }> = [];
  if (fact.subject) rows.push({ label: "谁", value: fact.subject, emphasis: true });
  if (did) rows.push({ label: "做了什么", value: did });
  if (date) rows.push({ label: "时间", value: <time dateTime={date} className="num">{tx(`${Number(date.slice(0, 4))}年${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`)}</time> });
  const totalCount = rows.length + (fact.quote ? 1 : 0);
  // A subject alone repeats the source line; the card needs something more to say.
  if (totalCount < 2) return null;
  return (
    <section aria-label={tx("事实")} className="well mt-6 rounded-card border border-line-soft border-l-2 border-l-accent/60 px-4 py-3.5 lg:px-5 lg:py-4">
      {rows.length > 0 && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-2 text-[13.5px] leading-[1.7]">
          {rows.map((r) => (
            <div key={r.label} className="contents">
              <dt className="pt-[2px] text-[11.5px] font-medium tracking-[0.06em] text-ink-4"><Text value={r.label} /></dt>
              <dd className={r.emphasis ? "font-medium text-ink" : "text-ink-2"}>{r.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {fact.quote && (
        <div className={rows.length > 0 ? "mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 border-t border-line-soft pt-3 text-[13.5px] leading-[1.7]" : "grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 text-[13.5px] leading-[1.7]"}>
          <span className="pt-[2px] text-[11.5px] font-medium tracking-[0.06em] text-ink-4"><Text value="引文" /></span>
          <q className="block border-l-2 border-accent/40 pl-3 italic text-ink-2">{fact.quote}</q>
        </div>
      )}
    </section>
  );
}

/** "当事人" for an author who is the news's own source, "转述" for one passing it on (not "一手", the first-party channel). */
export function AuthorRoleMark({ role, deck = false }: { role: SiteItemDetail["authorRole"]; deck?: boolean }) {
  if (!role) return null;
  const tone = deck
    ? role === "principal"
      ? "border border-[rgb(132_204_178/.35)] bg-[rgb(104_184_155/.18)] text-[#98dcc4]"
      : "border border-[rgb(182_206_236/.22)] bg-[rgb(228_238_250/.08)] text-[var(--deck-dim)]"
    : role === "principal"
      ? "bg-ok-soft text-ok-ink"
      : "bg-bg-sunk text-ink-3";
  return (
    <span className={`inline-flex items-center rounded-mark px-1.5 py-px text-[11.5px] font-medium leading-[1.35] ${tone}`}>
      <Text value={role === "principal" ? "当事人" : "转述"} />
    </span>
  );
}

/** An X post's views and likes as they were when it was collected. */
export function XCountsLine({ counts }: { counts: NonNullable<SiteItemDetail["xCounts"]> }) {
  const tx = useTranslate();
  const locale = useLocale();
  const format = new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en", { notation: "compact", maximumFractionDigits: 1 });
  const parts = [
    counts.views !== null ? tx("{0} 次浏览", format.format(counts.views)) : null,
    counts.favorite !== null ? tx("{0} 赞", format.format(counts.favorite)) : null,
    counts.retweet !== null ? tx("{0} 转发", format.format(counts.retweet)) : null,
  ].filter(Boolean);
  if (parts.length === 0) return null;
  return (
    <p className="num mt-2 text-[12.5px] tracking-[0.01em] text-ink-4">
      {parts.join(" · ")} <span className="opacity-75"><Text value="（收录时）" /></span>
    </p>
  );
}

/** "这件事到目前为止": the event's digest, expanded inline on summary-only pages or behind a toggle under full text. */
export function StoryDigest({ digest, lang, expanded = false, promoted = false }: { digest: string; lang: string; expanded?: boolean; promoted?: boolean }) {
  const [open, setOpen] = useState(expanded);
  const paragraphs = digest
    .trim()
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  // Roughly what four lines hold on a phone; a shorter digest or an already-expanded section needs no toggle.
  const long = !expanded && (digest.length > 120 || paragraphs.length > 1);
  const showAll = expanded || open || !long;
  return (
    <section className={promoted ? "mt-8 border-t border-line-soft pt-6" : "mt-10 border-t border-line pt-6"}>
      <h2 className="text-[12px] font-semibold tracking-[0.08em] uppercase text-ink-3"><Text value="这件事到目前为止" /></h2>
      {showAll ? (
        <div lang={lang} className={`mt-3 space-y-3.5 text-ink-2 [text-wrap:pretty] ${promoted ? "text-[15.5px] leading-[1.88]" : "text-[15px] leading-[1.85]"}`}>
          {paragraphs.map((paragraph, index) => (
            <p key={index} className="whitespace-pre-line"><RichInline text={paragraph} /></p>
          ))}
        </div>
      ) : (
        <p lang={lang} className="mt-2.5 line-clamp-4 whitespace-pre-line text-[15px] leading-[1.85] text-ink-2 [text-wrap:pretty]"><RichInline text={digest} /></p>
      )}
      {long && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="mt-2 inline-flex items-center gap-1 rounded-mark px-1 -ml-1 py-0.5 text-[12.5px] font-medium text-ink-3 transition-colors hover:text-accent">
          <Text value={open ? "收起" : "展开"} />
          <IconChevronDown size={13} className={`transition-transform duration-200 ease-[var(--spring-snappy)] ${open ? "rotate-180" : ""}`} />
        </button>
      )}
    </section>
  );
}
