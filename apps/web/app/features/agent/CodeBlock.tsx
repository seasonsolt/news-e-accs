import { useTranslate } from "../../lib/i18n";
import { useState } from "react";
import { copyText } from "../../lib/clipboard";
import { IconCheck, IconCopy } from "../../components/icons";

export function CopyButton({ text, label = "复制", className = "" }: { text: string; label?: string; className?: string }) {
  const tx = useTranslate();
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        await copyText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      className={`tap-scale inline-flex min-h-11 items-center gap-1 rounded-mark border border-line bg-surface px-3 text-[12px] transition-colors lg:h-7 lg:min-h-0 lg:px-2 ${copied ? "text-ok" : "text-ink-3 hover:border-line-strong hover:text-ink"} ${className}`}
      aria-label={copied ? tx("已复制") : tx(label)}
    >
      <span key={copied ? "ok" : "copy"} className={copied ? "anim-swap-in" : ""}>
        {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
      </span>
      {copied ? tx("已复制") : tx(label)}
    </button>
  );
}

/** Code panel on the page's quiet grey, with a copy button; `lang` is only a label. Prompts in plain words `wrap`. */
export function CodeBlock({ code, lang, title, wrap = false, className = "my-4" }: { code: string; lang?: string; title?: string; wrap?: boolean; className?: string }) {
  return (
    <div className={`overflow-hidden rounded-card border border-line bg-surface ${className}`}>
      <div className="flex items-center justify-between border-b border-line-soft px-4 py-2">
        <span className="text-[12px] text-ink-4">{title ?? lang ?? ""}</span>
        <CopyButton text={code} />
      </div>
      <pre className={`mono scrollbar-thin bg-bg-sunk/60 px-4 py-4 text-[13px] leading-[1.75] text-ink-2 dark:bg-bg-muted/40 ${wrap ? "whitespace-pre-wrap break-words" : "overflow-x-auto overscroll-x-contain"}`}>
        <code>{code}</code>
      </pre>
    </div>
  );
}
