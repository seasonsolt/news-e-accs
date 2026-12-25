import { Picture } from "../../components/ui/Picture";
import { useTranslate } from "../../lib/i18n";
import { useState } from "react";
import type { MediaView } from "@aihot/contracts/site";
import { Lightbox } from "../../components/ui/Lightbox";
import { outboundLink } from "../../lib/engagement";

/** A round play mark over a video's still. */
function PlayMark() {
  return (
    <span className="absolute inset-0 grid place-items-center bg-black/10 transition-colors duration-200 group-hover:bg-black/20" aria-hidden="true">
      <span className="grid size-12 place-items-center rounded-full bg-black/65 text-white shadow-sm ring-1 ring-white/35 transition-transform duration-200 ease-[var(--spring-snappy)] group-hover:scale-[1.08] group-active:scale-95 lg:bg-black/60 lg:shadow-[0_8px_24px_rgba(0,0,0,0.38)] lg:backdrop-blur-md">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" className="ml-0.5">
          <path d="M7 4.5v15a1 1 0 001.5.87l13-7.5a1 1 0 000-1.74l-13-7.5A1 1 0 007 4.5z" />
        </svg>
      </span>
    </span>
  );
}

/**
 * The post's pictures as tiles, all of them (X allows up to nine; list cards show four). Images open in
 * a viewer that steps through them; videos are only a still in our data, so they open the original post.
 */
export function MediaGallery({ media, postUrl, contain = false }: { media: MediaView[]; postUrl: string; contain?: boolean }) {
  const tx = useTranslate();
  const [open, setOpen] = useState<number | null>(null);
  const shown = media.slice(0, 9);
  const images = shown.filter((m) => m.kind !== "video");
  const single = shown.length === 1;
  const tile = contain
    ? "group relative overflow-hidden rounded-card border border-line bg-surface p-1.5 shadow-[var(--shadow-card)] transition-[border-color,box-shadow] duration-200 hover:border-line-strong hover:shadow-[var(--shadow-card-hover)]"
    : `group relative overflow-hidden border border-line bg-bg-sunk shadow-[var(--shadow-card)] transition-[border-color,box-shadow] duration-200 hover:border-line-strong hover:shadow-[var(--shadow-card-hover)] ${single ? "max-w-[520px] rounded-card" : "aspect-[16/10] rounded-tile"}`;
  return (
    <>
      <div className={contain ? "mt-3 grid grid-cols-1 gap-3" : `mt-6 grid gap-2.5 ${single ? "grid-cols-1" : shown.length === 2 || shown.length === 4 ? "grid-cols-2" : "grid-cols-2 sm:grid-cols-3"}`}>
        {shown.map((m) => {
          // A video whose still is unknown: a plain tile in the video's shape under the play mark.
          const img = m.kind === "video" && !m.poster ? (
            <span className={`block w-full bg-gradient-to-br from-bg-sunk to-line-soft ${single || contain ? "" : "h-full"}`}
              style={single || contain ? { aspectRatio: m.width && m.height ? `${m.width} / ${m.height}` : "16 / 9" } : undefined} />
          ) : (
            <Picture
              src={m.poster ?? m.url}
              srcSet={m.srcSet}
              sizes={contain ? "(min-width: 768px) 720px, calc(100vw - 32px)" : single ? "auto, (min-width: 560px) 520px, calc(100vw - 32px)" : "auto, (min-width: 800px) 248px, (min-width: 640px) calc(33.333vw - 19px), calc(50vw - 24px)"}
              width={m.width ?? undefined}
              height={m.height ?? undefined}
              decoding="async"
              alt={m.alt ?? ""}
              loading="lazy"
              className={contain
                ? "block max-h-[460px] w-full rounded-tile object-contain"
                : `block w-full object-cover transition-transform duration-400 ease-[var(--spring-smooth)] group-hover:scale-[1.02] ${single ? "max-h-[420px]" : "h-full"}`}
              style={!contain && single && m.width && m.height ? { aspectRatio: `${m.width} / ${m.height}` } : undefined}
            />
          );
          return m.kind === "video" ? (
            <a key={m.url} href={postUrl} target="_blank" rel="noopener noreferrer" {...outboundLink(postUrl)} aria-label={tx("打开原推播放视频")} className={tile}>
              {img}
              <PlayMark />
            </a>
          ) : (
            <button key={m.url} type="button" onClick={() => setOpen(images.indexOf(m))} aria-label={m.alt ? tx("查看大图：{0}", m.alt) : tx("查看大图")} className={`${tile} cursor-zoom-in`}>
              {img}
            </button>
          );
        })}
      </div>
      <Lightbox images={images.map((m) => ({ src: m.url, alt: m.alt }))} index={open} onIndex={setOpen} onClose={() => setOpen(null)} />
    </>
  );
}
