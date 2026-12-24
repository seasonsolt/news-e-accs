import type { SiteItemDetail } from "@aihot/contracts/site";
import { Text, useLocale, useTranslate } from "../../lib/i18n";
import { RichInline } from "./StoryBrief";

/** Text up to the end of its first sentence, and the rest: the page sets the first one large. */
export function firstSentence(text: string): [string, string] {
  // A Latin full stop ends a sentence only after a word or a figure, never after an initial or "Inc.".
  const end = /^[\s\S]{12,}?(?:[。！？]|(?<=[\p{Ll}\d%)”"]{3})(?<!\b(?:Inc|Corp|Ltd|vs|Dr|Mr|Ms))[.!?](?=\s+[\p{Lu}\d“"]))/u.exec(text)?.[0];
  return end ? [end, text.slice(end.length).trim()] : [text, ""];
}

/** "当事人" for an author who is the news's own source, "转述" for one passing it on (not "一手", the first-party channel). */
export function AuthorRole({ role }: { role: SiteItemDetail["authorRole"] }) {
  return role ? <> · <Text value={role === "principal" ? "当事人" : "转述"} /></> : null;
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
  return <p className="item-note">{parts.join(" · ")} <Text value="（收录时）" /></p>;
}

/** "来龙去脉": the event's digest, and one sentence in the report's own words. */
export function StoryDigest({ digest, lang, quote, source }: { digest: string | null; lang: string; quote: string | null; source: string }) {
  const paragraphs = (digest ?? "").split(/\n\s*\n+/).map((p) => p.trim()).filter(Boolean);
  if (!paragraphs.length && !quote) return null;
  return (
    <section className="item-story">
      {paragraphs.length > 0 && <h2><Text value="来龙去脉" /></h2>}
      <div lang={lang}>{paragraphs.map((paragraph, i) => <p key={i} className="whitespace-pre-line"><RichInline text={paragraph} /></p>)}</div>
      {/* The report's own words are not translated, so their language is not the page's. */}
      {quote && <blockquote><p lang="und">“{quote}”</p><cite>{source}</cite></blockquote>}
    </section>
  );
}
