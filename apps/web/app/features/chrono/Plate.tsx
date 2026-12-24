import { useEffect, useRef, useState } from "react";
import { useMotionAllowed } from "../motion/preferences";
import { artSizes, artSrcSet, artUrl } from "./art";

/** An illustration under /media/art/ (at 800 and 1600), fading in; a missing one leaves the dark band. */
export function Plate({ src, alt = "", className, highResolution = false, sizes }: { src: string; alt?: string; className: string; sizes?: string; highResolution?: boolean }) {
  const image = useRef<HTMLImageElement>(null);
  const [broken, setBroken] = useState(false);
  const [aspect, setAspect] = useState(1.5);
  const allowed = useMotionAllowed();
  useEffect(() => {
    const loaded = image.current;
    if (!loaded?.complete) return;
    if (loaded.naturalWidth === 0) setBroken(true);
    else if (highResolution && loaded.naturalHeight) setAspect(loaded.naturalWidth / loaded.naturalHeight);
  }, [src, highResolution]);
  if (broken) return <div className={`${className} is-empty`} aria-hidden="true" />;
  return (
    <img
      ref={image}
      src={highResolution ? artUrl(src, 1600) : `${src}-1600.webp`}
      srcSet={highResolution ? artSrcSet(src) : `${src}-800.webp 800w, ${src}-1600.webp 1600w`}
      sizes={sizes ?? (highResolution ? artSizes(aspect) : "100vw")}
      alt={alt}
      fetchPriority="high"
      decoding="async"
      onLoad={(event) => {
        const loaded = event.currentTarget;
        if (highResolution && loaded.naturalHeight) setAspect(loaded.naturalWidth / loaded.naturalHeight);
      }}
      onError={() => setBroken(true)}
      className={`${className} ${allowed ? "motion-allowed" : ""}`}
    />
  );
}
