// One email field on the pages readers actually land on. Same double opt-in as /subscribe.
// The form is in the document (no client-only injection, no image) so it does not compete with LCP.
// The phone bar is mounted only after a reader has scrolled about 60%, and only on a phone.
import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { useLocation } from "react-router";
import type { SubscribeSource } from "@aihot/contracts/subscribe";
import { Link } from "../../lib/navigation";
import { Text, useLocale, useTranslate } from "../../lib/i18n";
import { dismissSubscribeBar, subscribeBarDismissed } from "../../lib/local-state";
import { isPhone } from "../../components/shell/screens";
import { claimSubscribeView, useSubscribeView } from "./useSubscribeView";
import { recordSubscribe, requestSubscribe } from "./flow";

type InlineSource = Extract<
  SubscribeSource,
  "home_button" | "daily_inline" | "chronicle_inline" | "story_inline" | "item_inline" | "concept" | "leaderboard_inline" | "essay_inline"
>;
export type Phase = { kind: "idle" } | { kind: "sending" } | { kind: "sent"; email: string } | { kind: "error"; message: string };

const DEFAULT_INLINE_COPY = {
  title: "每天一封，跟上 AI 的重要变化",
  body: "模型发布、价格变化、算力进展，附原始来源。免费，确认后开始发送，随时一键退订。",
};

const INLINE_COPY: Record<InlineSource, { title: string; body: string }> = {
  home_button: { ...DEFAULT_INLINE_COPY, title: "明天日出时，再来一份。" },
  chronicle_inline: DEFAULT_INLINE_COPY,
  story_inline: DEFAULT_INLINE_COPY,
  daily_inline: {
    title: "明早 07:00 把这样一份日报发到你邮箱",
    body: "和上面这份一样：几件值得看的事。免费，点确认信之后才会开始发送，每封信都能一键退订。",
  },
  item_inline: {
    title: "每天一封日报，不再漏掉重要进展",
    body: "精选模型发布、价格变化与算力动态，每条附原始来源。免费，确认后开始发送，随时一键退订。",
  },
  concept: {
    title: "每天跟进 e/acc 与前沿 AI 进展",
    body: "从算力扩张到模型突破，把每天真正改变曲线的事整理成一封邮件。免费，确认后开始发送，随时一键退订。",
  },
  essay_inline: {
    title: "新长文上线与每日 AI 简报，直达邮箱",
    body: "署名长文发布时会随日报一并送到，每天只需几分钟跟进前沿动态。免费，确认后开始发送，随时一键退订。",
  },
  leaderboard_inline: {
    title: "模型降价与榜单变动，第一时间收到简报",
    body: "把新模型发布、API 调价与算力突破放进每日简报，每条附原始来源。免费，确认后开始发送，随时一键退订。",
  },
};

const FIELD = "h-12 w-full rounded-full border border-line bg-bg px-4 text-[16px] text-ink outline-none transition-colors placeholder:text-ink-4 focus:border-[var(--accent)]";
const BUTTON = "inline-flex h-12 shrink-0 items-center justify-center rounded-full bg-ink px-5 text-[16px] font-semibold text-bg transition-[opacity,transform] duration-150 ease-[var(--spring-snappy)] hover:opacity-92 active:scale-[0.98] disabled:opacity-60";

export function SubscribeCta({ source, sample, sticky = false, place, title, body }: {
  source: InlineSource;
  /** The narrow card in a column beside the piece (the daily's), rather than the block after it. */
  place?: "aside";
  /** A real past issue (or the daily archive) so the promise is concrete. */
  sample?: { to: string; date?: string };
  /** Phone-only bar after roughly 60% of the page has been scrolled. Dismiss is remembered on this device. */
  sticky?: boolean;
  /** Optional page-specific heading/body copy (Chinese key translated via messages.ts), keeping `source` stable. */
  title?: string;
  body?: string;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  useSubscribeView(formRef, source);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [email, setEmail] = useState("");
  const submitted = phase.kind === "sent";
  const aside = place === "aside";
  // Two forms of one source can share a page (the daily's column and its end), so ids carry the place.
  const id = aside ? `${source}-aside` : source;
  const copy = INLINE_COPY[source];

  return (
    <>
      <section aria-labelledby={`subscribe-cta-${id}`} data-subscribe-cta={source} data-subscribe-place={place} className={aside ? "rounded-panel border border-line bg-surface/90 p-5 shadow-[var(--shadow-card)]" : "mt-10 rounded-card border border-line bg-surface px-4 py-5 sm:px-6"}>
        {submitted ? (
          <Sent email={phase.email} source={source} />
        ) : (
          <>
            <h2 id={`subscribe-cta-${id}`} className={`font-display italic leading-snug text-ink [font-synthesis-style:none] ${aside ? "text-[20px]" : "text-[24px] sm:text-[28px]"}`}>
              <Text value={aside ? "每天早上，把这样一份日报发到你邮箱" : (title ?? copy.title)} />
            </h2>
            <p className={`mt-2 max-w-[62ch] leading-relaxed text-ink-4 [text-wrap:pretty] ${aside ? "text-[13px]" : "text-[14px] text-ink-3"}`}>
              <Text value={aside ? "免费，确认后发送，随时一键退订。" : (body ?? copy.body)} />
              {sample && <>{" "}<SampleLink sample={sample} /></>}
            </p>
            <EmailForm id={`subscribe-email-${id}`} source={source} email={email} setEmail={setEmail} phase={phase} formRef={formRef} onPhase={setPhase} className="mt-4" />
          </>
        )}
      </section>
      {sticky && !submitted && <StickyBar source={source} sample={sample} inline={formRef} />}
    </>
  );
}

function SampleLink({ sample }: { sample: { to: string; date?: string } }) {
  return (
    <Link to={sample.to} className="inline-flex min-h-11 -my-2.5 items-center font-medium text-accent underline decoration-accent/30 underline-offset-[3px] hover:decoration-accent lg:my-0 lg:min-h-0">
      <Text value="看一份往期日报" />
      {sample.date ? <span className="num"> · {sample.date}</span> : null}
    </Link>
  );
}

const RESEND_WAIT_SECONDS = 60;

export function ResendConfirmButton({ email, source = "subscribe_page", tone = "surface" }: {
  email: string;
  source?: SubscribeSource;
  tone?: "surface" | "dark";
}) {
  const tx = useTranslate();
  const locale = useLocale();
  const [cooldown, setCooldown] = useState(RESEND_WAIT_SECONDS);
  const [status, setStatus] = useState<"idle" | "sending" | "resent" | "error">("idle");
  const [errorMessage, setErrorMessage] = useState("");

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setInterval(() => setCooldown((prev) => (prev > 1 ? prev - 1 : 0)), 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  async function onResend() {
    if (cooldown > 0 || status === "sending") return;
    setStatus("sending");
    setErrorMessage("");
    const error = await requestSubscribe(email, locale, source, { resend: true });
    if (error) {
      recordSubscribe("subscribe_error", source, locale, error.reason);
      setStatus("error");
      setErrorMessage(error.detail);
      return;
    }
    setStatus("resent");
    setCooldown(RESEND_WAIT_SECONDS);
  }

  const buttonCls = tone === "dark"
    ? "tap-scale inline-flex min-h-11 items-center rounded-full border border-[#f6ead2]/35 bg-[#f6ead2]/10 px-4 text-[13px] font-medium text-[#f6ead2] transition-colors hover:bg-[#f6ead2]/20 disabled:cursor-not-allowed disabled:opacity-60 lg:h-9 lg:min-h-0"
    : "tap-scale inline-flex min-h-11 items-center rounded-full border border-line bg-bg px-4 text-[13px] font-medium text-ink-2 transition-colors hover:border-accent/50 hover:text-ink disabled:cursor-not-allowed disabled:opacity-60 lg:h-9 lg:min-h-0";

  return (
    <div className={tone === "dark" ? "mt-1 flex flex-col items-center gap-1.5" : "mt-3 flex flex-wrap items-center gap-3"}>
      <button type="button" data-subscribe-resend disabled={cooldown > 0 || status === "sending"} onClick={onResend} className={buttonCls}>
        {status === "sending"
          ? tx("重新发送中…")
          : cooldown > 0
            ? tx("{0} 秒后可重新发送确认邮件", cooldown)
            : tx("没收到？重新发送确认邮件")}
      </button>
      {status === "resent" && (
        <p className={tone === "dark" ? "text-[13px] text-[#e8c98a]" : "text-[13px] text-accent"}>
          {tx("已重新发送确认邮件至 {0}，请稍候查收。", email)}
        </p>
      )}
      {status === "error" && (
        <p role="alert" className={tone === "dark" ? "text-[13px] text-[#ffb89a]" : "text-[13px] text-hot"}>
          {tx(errorMessage)}
        </p>
      )}
    </div>
  );
}

export function Sent({ email, source = "subscribe_page" }: { email: string; source?: SubscribeSource }) {
  const tx = useTranslate();
  return (
    <div role="status">
      <h2 className="font-display text-[24px] italic leading-tight text-ink [font-synthesis-style:none]"><Text value="去邮箱点一下 e/acc 确认链接" /></h2>
      <p className="mt-2 max-w-[62ch] text-[14px] leading-relaxed text-ink-3">{tx("确认邮件已由 daily@e-acc.ai（e/acc）发往 {0}。打开收件箱并点击邮件里的「确认订阅」，即可接收下一期日报。", email)}</p>
      <p className="mt-2 max-w-[62ch] text-[13px] leading-relaxed text-ink-4"><Text value="没在收件箱看到？请顺便检查 Gmail「推广（Promotions）」或 QQ 邮箱 / Hotmail / Outlook「垃圾邮件（Spam）」，或直接搜索 daily@e-acc.ai。" /></p>
      <ResendConfirmButton email={email} source={source} />
    </div>
  );
}

export function EmailForm({ id, source, email, setEmail, phase, formRef, onPhase, className = "", compact = false, buttonLabel = "订阅" }: {
  id: string;
  source: SubscribeSource;
  email: string;
  setEmail: (value: string) => void;
  phase: Phase;
  formRef?: RefObject<HTMLFormElement | null>;
  onPhase: (phase: Phase) => void;
  className?: string;
  /** One row, for the phone bar where a stacked field would cover the page. */
  compact?: boolean;
  buttonLabel?: string;
}) {
  const tx = useTranslate();
  const locale = useLocale();
  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    recordSubscribe("subscribe_submit", source, locale);
    onPhase({ kind: "sending" });
    const error = await requestSubscribe(email, locale, source);
    if (error) {
      recordSubscribe("subscribe_error", source, locale, error.reason);
      onPhase({ kind: "error", message: error.detail });
      return;
    }
    recordSubscribe("subscribe_success", source, locale);
    onPhase({ kind: "sent", email: email.trim() });
  }
  return (
    <form ref={formRef} className={className} onSubmit={onSubmit}>
      <div className={compact ? "flex gap-2" : "flex flex-col gap-2 sm:flex-row"}>
        <label htmlFor={id} className="sr-only"><Text value="邮箱地址" /></label>
        <input
          id={id}
          type="email"
          name="email"
          required
          autoComplete="email"
          autoCapitalize="off"
          inputMode="email"
          spellCheck={false}
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            if (phase.kind === "error") onPhase({ kind: "idle" });
          }}
          placeholder={tx("输入邮箱")}
          className={`${FIELD} min-w-0 ${compact ? "flex-1" : "sm:flex-1"}`}
        />
        <button type="submit" disabled={phase.kind === "sending"} className={BUTTON}>
          {phase.kind === "sending" ? tx("确认中…") : tx(buttonLabel)}
        </button>
      </div>
      {phase.kind === "error" && <p role="alert" className="mt-2 text-[14px] text-hot">{tx(phase.message)}</p>}
    </form>
  );
}

/** Sits above the phone tab bar. Hidden while the inline form is on screen, and after the reader closes it. */
function StickyBar({ source, sample, inline }: { source: InlineSource; sample?: { to: string; date?: string }; inline: RefObject<HTMLFormElement | null> }) {
  const tx = useTranslate();
  const locale = useLocale();
  const pageKey = useLocation().pathname;
  const [email, setEmail] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (subscribeBarDismissed()) return;
    let frame = 0;
    let idle = 0;
    let stopped = false;
    const inlineVisible = () => {
      const node = inline.current;
      if (!node) return false;
      const rect = node.getBoundingClientRect();
      return rect.bottom > 80 && rect.top < window.innerHeight - 80;
    };
    const update = () => {
      frame = 0;
      if (stopped || subscribeBarDismissed() || phase.kind === "sent") return;
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const progress = max > 80 ? window.scrollY / max : 0;
      setShown(isPhone() && progress >= 0.6 && !inlineVisible());
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(update); };
    const start = () => {
      if (stopped) return;
      update();
      window.addEventListener("scroll", onScroll, { passive: true });
      window.addEventListener("resize", onScroll, { passive: true });
    };
    if (window.requestIdleCallback) idle = window.requestIdleCallback(start, { timeout: 1500 });
    else start();
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      if (idle) window.cancelIdleCallback(idle);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [inline, phase.kind]);

  useEffect(() => {
    if (!shown || !claimSubscribeView(pageKey, "sticky_mobile", locale)) return;
    recordSubscribe("subscribe_view", "sticky_mobile", locale);
  }, [shown, pageKey, locale]);

  if (!shown) return null;
  return (
    <div
      data-subscribe-sticky="sticky_mobile"
      role="region"
      aria-label={tx("订阅日报")}
      className="mobile-glass fixed inset-x-3 bottom-[calc(var(--bottom-offset,62px)+8px)] z-30 rounded-card border border-line bg-surface/95 p-3 shadow-[var(--shadow-pop)] lg:hidden"
    >
      {phase.kind === "sent" ? (
        <div className="flex items-start gap-2">
          <p role="status" className="min-w-0 flex-1 text-[14px] leading-relaxed text-ink-2">{tx("确认邮件已由 daily@e-acc.ai（e/acc）发往 {0}。点击里面的确认链接即可接收日报；若未看到，请检查收件箱、推广（Promotions）或 QQ/Hotmail 垃圾邮件（Spam）。", phase.email)}</p>
          <button type="button" aria-label={tx("关掉订阅提示")} onClick={() => setShown(false)} className="tap-scale -mr-2 -mt-2 flex size-11 shrink-0 items-center justify-center rounded-full text-ink-3 hover:bg-bg-sunk hover:text-ink">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
      ) : (
      <>
      <div className="flex items-center justify-between gap-3">
        <p className="text-[14px] font-semibold leading-snug text-ink"><Text value="明早 07:00 发到你邮箱" /></p>
        <button
          type="button"
          aria-label={tx("关掉订阅提示")}
          onClick={() => {
            recordSubscribe("subscribe_dismiss", "sticky_mobile", locale);
            dismissSubscribeBar();
            setShown(false);
          }}
          className="tap-scale -mr-2 -my-1.5 flex size-11 shrink-0 items-center justify-center rounded-full text-ink-3 hover:bg-bg-sunk hover:text-ink"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>
      <EmailForm id={`subscribe-email-sticky-${source}`} source="sticky_mobile" email={email} setEmail={setEmail} phase={phase} compact onPhase={(next) => {
        if (next.kind === "sent") dismissSubscribeBar();
        setPhase(next);
      }} className="mt-2" />
      {sample && <p className="mt-2 text-[13px]"><SampleLink sample={sample} /></p>}
      </>
      )}
    </div>
  );
}
