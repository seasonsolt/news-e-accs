// A still of the field in one of its lights: static responsive WebP with zero background WebGL overhead.
import type { PageLight } from "./light.ts";
import "./light.css";

function Still({ light, className = "", lazy, sizes }: { light: PageLight; className?: string; lazy: boolean; sizes: string }) {
  const src = (width: number) => `/media/art/story-sky/${light}-${width}.webp`;
  return <img className={`sky-plate ${className}`} src={src(1600)} srcSet={[800, 1600, 2400].map((width) => `${src(width)} ${width}w`).join(", ")} sizes={sizes} width={1600} height={900}
    alt="" decoding="async" loading={lazy ? "lazy" : undefined} fetchPriority={lazy ? undefined : "high"} />;
}

/** The light's still, and the evening's for readers who keep to the dark appearance: light.css shows one, and a hidden lazy picture is not fetched. */
export function SkyPlate({ light, lazy = false, sizes }: { light: PageLight; lazy?: boolean; sizes: string }) {
  if (light === "evening") return <Still light="evening" lazy={lazy} sizes={sizes} />;
  return <><Still light={light} className="is-of-page" lazy={lazy} sizes={sizes} /><Still light="evening" className="is-kept-evening" lazy sizes={sizes} /></>;
}
