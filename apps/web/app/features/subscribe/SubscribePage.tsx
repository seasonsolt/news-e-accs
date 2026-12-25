import { useRef, useState } from "react";
import type { ReportDetail } from "@aihot/contracts/site";
import type { SubscribeSource } from "@aihot/contracts/subscribe";
import { EDITION_TIMES, SITE } from "@aihot/site";
import { Link } from "../../lib/navigation";
import { Text, useLocale, useTranslate } from "../../lib/i18n";
import { localePath } from "../../lib/locale";
import { Deck } from "../../components/shell/Deck";
import { EmailForm, Sent, type Phase } from "./SubscribeCta";
import { useSubscribeView } from "./useSubscribeView";

/** How many of the issue's events the letter preview lists before saying how many more follow. */
const PREVIEW_ROWS = 6;

/**
 * The sign-up in the morning's light beside the latest issue as it arrives: the letter's plate, its headline and the numbered
 * list it opens with (newsletter/mail.ts), so the promise is the real thing.
 */
export function SubscribePage({ report, source }: { report: ReportDetail | null; source: SubscribeSource }) {
  const tx = useTranslate();
  const locale = useLocale();
  const formRef = useRef<HTMLFormElement>(null);
  const [email, setEmail] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  useSubscribeView(formRef, source);
  const seen = new Set<string>();
  const entries = report ? report.sections.flatMap((s) => s.items).filter((item) => {
    const key = item.itemId ?? item.sourceUrl;
    if (!item.available || seen.has(key)) return false;
    seen.add(key);
    return true;
  }) : [];
  const facts: Array<[string, string]> = [
    [tx("时间"), tx("每天 {0}（北京时间）", EDITION_TIMES.daily)],
    [tx("内容"), tx("十件左右的事，每条附原文")],
    [tx("退订"), tx("每封信底部，一键退订")],
  ];
  return (
    <div className="pb-10">
      <Deck wheat light="dawn" label={tx("订阅日报")} kicker={<>{SITE.name} · <Text value="每日 AI 简报" /></>} title={tx("每天几分钟，看懂 AI 的重要变化")}
        description={<Text value="模型发布、价格变化、算力进展。把值得关注的几件事和原始来源，整理成一封邮件。" />}>
        <div className="max-w-[540px]" data-subscribe-page-form>
          {phase.kind === "sent" ? <Sent email={phase.email} source={source} /> : <>
            <EmailForm id="subscribe-page-email" source={source} email={email} setEmail={setEmail} phase={phase} formRef={formRef} onPhase={setPhase} buttonLabel="免费订阅日报" />
            <p className="mt-3 flex flex-wrap items-center gap-x-1.5 text-[13px]"><Text value={locale === "en" ? "你将收到英文日报" : "你将收到中文日报"} /><span aria-hidden="true">·</span>
              <a href={`${localePath("/subscribe", locale === "en" ? "zh" : "en")}?from=${source}`} className="inline-flex min-h-11 -my-2.5 items-center underline underline-offset-4 lg:my-0 lg:min-h-0">{locale === "en" ? "Read in Chinese" : "改为英文日报"}</a></p>
          </>}
        </div>
      </Deck>
      {/* Desktop: the letter stands in front of the field, its head up in the sky. */}
      <div className="mt-8 grid grid-cols-1 items-start gap-10 lg:mt-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,460px)] lg:gap-16">
        <div>
          <dl className="grid grid-cols-1 gap-3.5 border-y border-line py-5 sm:grid-cols-3 sm:gap-4">
            {facts.map(([term, value]) => <div key={term}>
              <dt className="text-[13px] font-semibold text-accent">{term}</dt>
              <dd className="mt-1.5 text-[14px] leading-snug text-ink-2">{value}</dd>
            </div>)}
          </dl>
          <p className="mt-5 max-w-[62ch] text-[14px] leading-relaxed text-ink-3"><Text value="每天一封，所选语言的日报就绪后发送。点击确认邮件后才会开始，每封都能一键退订。" /></p>
        </div>
        <section aria-labelledby="sample-title" className="relative -order-1 lg:order-none lg:-mt-[370px]">
          <h2 id="sample-title" className="mb-3 text-[14px] font-semibold text-[color:var(--deck-ink)] max-lg:text-ink-3">
            <Text value="你会收到的这封信" />{report && <span className="num"> · {report.key}</span>}
          </h2>
          {report ? (
            <div className="overflow-hidden rounded-panel border border-line bg-raised text-ink shadow-[var(--shadow-pop)]">
              <div className="flex items-center gap-3 border-b border-line-soft px-4 py-3 text-[13px]">
                <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full bg-accent-soft font-display text-[16px] italic text-accent">e/</span>
                <span className="min-w-0">
                  <span className="block font-semibold text-ink">{SITE.name} <Text value="日报" /></span>
                  <span className="block truncate text-ink-3">{report.lead?.title ?? report.title}</span>
                </span>
              </div>
              <img src="/media/art/mail-daily-v2.jpg" alt="" width={1200} height={560} decoding="async" className="block h-auto w-full" />
              <div className="px-5 pb-6 pt-5 sm:px-7">
                <h3 className="font-display text-[24px] leading-snug text-ink">{report.lead?.title ?? report.title}</h3>
                {entries.length > 0 && <>
                  <p className="mt-5 border-b border-line-strong pb-2 text-[12px] font-semibold tracking-[0.1em] text-accent">{tx("今天这 {0} 件事", entries.length)}</p>
                  <ol>
                    {entries.slice(0, PREVIEW_ROWS).map((item, index) => <li key={item.itemId ?? item.sourceUrl} className="flex gap-3 border-b border-line-soft py-2.5">
                      <span className="num w-5 shrink-0 text-right text-[16px] font-black text-accent">{index + 1}</span>
                      <span className="min-w-0 text-[14px] leading-relaxed text-ink">{item.title}</span>
                    </li>)}
                  </ol>
                  {entries.length > PREVIEW_ROWS && <p className="mt-3 text-[13px] text-ink-3">{tx("另外 {0} 件，然后是每一条的全文", entries.length - PREVIEW_ROWS)}</p>}
                </>}
              </div>
            </div>
          ) : <p className="rounded-card border border-line bg-surface p-6 text-[14px] leading-relaxed text-ink-3"><Text value="首份日报准备中。你可以先浏览精选新闻，了解我们关注的内容。" /><Link to="/" className="mt-3 inline-flex min-h-11 items-center text-accent lg:mt-4 lg:min-h-0"><Text value="浏览精选新闻" /> →</Link></p>}
          {report && <Link to={`/daily/${report.key}`} className="mt-3 inline-flex min-h-11 items-center text-[14px] font-semibold text-accent underline underline-offset-4 lg:mt-4 lg:min-h-0"><Text value="阅读这期完整日报" /> →</Link>}
        </section>
      </div>
    </div>
  );
}
