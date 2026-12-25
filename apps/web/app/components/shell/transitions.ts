// Spatial page transitions: on phones a deeper page slides over a gently receding previous screen
// ("push") and the app's own back control reverses it ("back"); on desktop a brief luminance & vertical
// settle ("soft") replaces jarring hard cuts, while browser history POP keeps native swipe feel ("none").
import { useLayoutEffect } from "react";
import { useLocation, useNavigationType } from "react-router";
import { reducedMotion } from "../../lib/motion";
import { isPhone } from "./screens";

let goingBack = false;

/** Called just before navigating back from the app's own controls (the bar's back button, a tab tapped deeper in). */
export function markBack() {
  goingBack = true;
}

/** In the root: marks the direction of each page change while it is committed, before the transition animates. */
export function usePageTransition() {
  const { key } = useLocation();
  const type = useNavigationType();
  useLayoutEffect(() => {
    if (reducedMotion()) {
      document.documentElement.dataset.vt = "none";
    } else if (!isPhone()) {
      document.documentElement.dataset.vt = type === "POP" ? "none" : "soft";
    } else {
      document.documentElement.dataset.vt = goingBack ? "back" : type === "POP" ? "none" : "push";
    }
    goingBack = false;
  }, [key, type]);
}
