import { useEffect, useState } from "react";
import { Link } from "../../lib/navigation";
import { Text, useTranslate } from "../../lib/i18n";
import { onFirstStar } from "../../lib/local-state";
import { IconBookmark, IconClose } from "../icons";

/** After this device's first star, says once where 收藏 lives: the page sits under 更多 and the star
 * itself gives no hint of it. Fades on its own; a device that already had stars never sees it. */
export function FirstStarHint() {
  const tx = useTranslate();
  const [shown, setShown] = useState(false);
  useEffect(() => onFirstStar(() => setShown(true)), []);
  useEffect(() => {
    if (!shown) return;
    const t = setTimeout(() => setShown(false), 6000);
    return () => clearTimeout(t);
  }, [shown]);
  if (!shown) return null;
  return (
    <div role="status"
      className="mobile-toast anim-notice-in flex min-h-11 items-center gap-2 rounded-full bg-ink py-1 pl-4 pr-1 text-[13px] text-bg shadow-[var(--shadow-pop)] ring-1 ring-inset ring-bg/12 lg:min-h-0 lg:bg-ink/95 lg:py-1.5 lg:pr-1.5 lg:backdrop-blur-md">
      <IconBookmark size={14} filled className="shrink-0" />
      <span className="min-w-0 truncate"><Text value="已收藏在这台设备上" /></span>
      <Link to="/starred" onClick={() => setShown(false)} className="inline-flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-full bg-bg/15 px-3 font-medium transition-[background-color,transform] duration-150 ease-[var(--spring-snappy)] hover:bg-bg/25 active:scale-[0.96] lg:min-h-0 lg:py-1"><Text value="查看收藏" /></Link>
      <button type="button" aria-label={tx("关闭")} onClick={() => setShown(false)} className="flex size-11 shrink-0 items-center justify-center rounded-full opacity-75 transition-[opacity,transform] duration-150 hover:opacity-100 active:scale-[0.9] lg:size-7">
        <IconClose size={14} />
      </button>
    </div>
  );
}
