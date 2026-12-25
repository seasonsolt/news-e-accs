// The front page's opening field: one screen of wheat, sky and the 1:4:9 monolith. Scrolling gently drifts the
// camera forward as the reader enters the picks below; once the hero leaves view, rendering stops completely
// so reading the feed costs zero GPU. Loaded with three.js on demand; without it, the painted sky stays.
import { watchAppearance } from "../../lib/local-state";
import { isNavigationPending, onNavigationActivity } from "../../lib/tab-preload";
import type { Field } from "./field.ts";
import { isDaylight, skyGradient } from "../sky/sky.ts";

export interface WalkHandle {
  /** The sound of the wind; only ever turned on by the reader. */
  listen(on: boolean): void;
  /** Call Santa to swoop over the 1:4:9 monolith and drop a gift. */
  greet(): void;
  stop(): void;
}

const EVENING_HOUR = 21.4;
const clamp = (x: number, low = 0, high = 1) => Math.min(high, Math.max(low, x));

/** Band-passed noise that rises and falls with the gusts. */
function createWind() {
  const context = new AudioContext();
  const buffer = context.createBuffer(2, context.sampleRate * 6, context.sampleRate);
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel);
    let last = 0;
    for (let i = 0; i < data.length; i++) {
      last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
      data[i] = last * 2.4 + (Math.random() - 0.5) * 0.05;
    }
  }
  const noise = context.createBufferSource(), band = context.createBiquadFilter(), volume = context.createGain();
  noise.buffer = buffer; noise.loop = true;
  band.type = "bandpass"; band.frequency.value = 420; band.Q.value = 0.5; volume.gain.value = 0;
  noise.connect(band).connect(volume).connect(context.destination);
  noise.start();
  return { context, band, volume };
}

/** Soft crystalline three-note winter chime played only when the reader has enabled wind audio. */
function playChime(context: AudioContext) {
  const now = context.currentTime;
  for (const [index, freq] of [659.25, 830.61, 987.77].entries()) {
    const osc = context.createOscillator();
    const gain = context.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, now + index * 0.09);
    gain.gain.setValueAtTime(0.0001, now + index * 0.09);
    gain.gain.exponentialRampToValueAtTime(0.05, now + index * 0.09 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + index * 0.09 + 0.9);
    osc.connect(gain).connect(context.destination);
    osc.start(now + index * 0.09);
    osc.stop(now + index * 0.09 + 0.95);
  }
}

/**
 * `root` holds a [data-field-stage] for the canvas. In dark appearance the field stands in evening light so
 * dark-mode readers never hit a bright noon flash; otherwise it follows the Beijing hour.
 */
const winterSky = (day: boolean) => day
  ? "linear-gradient(180deg, #74a0c3 0%, #b7d2e5 54%, #eef4f8 100%)"
  : "linear-gradient(180deg, #040c1c 0%, #0a1934 56%, #182d4d 100%)";

export function startWalk(root: HTMLElement, { hours, wind: strength, still, snow = false, onStoneTap }: { hours: number; wind: number; still: boolean; snow?: boolean; onStoneTap?: () => void }): WalkHandle {
  const stage = root.querySelector<HTMLElement>("[data-field-stage]")!;
  const small = window.matchMedia("(max-width: 760px)").matches;
  const mobileShell = small || window.matchMedia("(max-width: 960px), (hover: none)").matches;

  let field: Field | null = null;
  let canvas: HTMLCanvasElement | null = null;
  let audio: ReturnType<typeof createWind> | null = null;
  let listening = false;
  let stopped = false;
  let near = true;
  let visible = typeof document === "undefined" ? true : !document.hidden;
  let navPaused = isNavigationPending();
  let frame = 0;
  let timer = 0;
  let bootTimer = 0;
  let bootIdle = 0;
  let bootFrame = 0;
  let bootRequested = false;
  let fieldReady = false;

  const activeHours = () => (document.documentElement.getAttribute("data-theme") === "dark" ? EVENING_HOUR : hours);
  const syncSky = () => {
    const h = activeHours();
    const day = isDaylight(h);
    root.dataset.sky = day ? "day" : "night";
    root.style.setProperty("--sky", snow ? winterSky(day) : skyGradient(h));
    return h;
  };

  let heroHeight = 800;
  const measure = () => { heroHeight = Math.max(320, root.getBoundingClientRect().height); };
  const goalDepth = () => clamp(window.scrollY / heroHeight) * 0.55;

  const pointer = { x: 0, y: 0, lx: 0, ly: 0, moved: false, hit: null as [number, number] | null, slot: 0 };
  let depth = 0, velocity = 0, clock = 20, previous = 0, frames = 0, pace = 16, slowStreak = 0, paused = false;
  const wind = 0.3 + 0.13 * Math.min(6, strength);

  const draw = (lean: [number, number], bob: number) => field?.render({ hours: activeHours(), depth, arrival: depth * 0.45, time: clock, wind, lean, bob });

  const paint = () => {
    syncSky();
    depth = goalDepth();
    if (field && near && visible) draw([0, 0], 0);
  };

  const scheduleNext = () => {
    if (small) {
      // Pace mobile WebGL via a ~24fps timer instead of firing rAF on every 60/120Hz vsync.
      timer = window.setTimeout(() => {
        timer = 0;
        tick(performance.now());
      }, 42);
    } else {
      frame = requestAnimationFrame(tick);
    }
  };

  const tick = (now: number) => {
    frame = 0;
    if (!field || !fieldReady || still || paused || navPaused || !near || !visible || stopped) return;
    const raw = Math.max(0, now - previous);
    previous = now;
    const dt = Math.min(0.05, raw / 1000), goal = goalDepth(), stiffness = 24;
    velocity += (stiffness * (goal - depth) - 2 * Math.sqrt(stiffness) * velocity) * dt;
    depth = clamp(depth + velocity * dt, 0, 0.65);
    clock += dt;
    pointer.lx += (pointer.x - pointer.lx) * dt * 2.2;
    pointer.ly += (pointer.y - pointer.ly) * dt * 2.2;
    for (const mark of field.trail) if (mark.z > 0 && (mark.w += dt) > 3) mark.z = 0;
    if (pointer.moved) {
      pointer.moved = false;
      const hit = field.pick(pointer.x, pointer.y);
      const far = hit && (pointer.hit ? Math.hypot(hit[0] - pointer.hit[0], hit[1] - pointer.hit[1]) : 9);
      if (hit && far! > 0.28) {
        field.trail[pointer.slot]!.set(hit[0], hit[1], clamp(0.55 + far! * 0.35, 0.5, 1.3), 0);
        pointer.slot = (pointer.slot + 1) % field.trail.length;
        pointer.hit = hit;
      }
    }
    if (audio && listening) audio.band.frequency.value = 300 + wind * 420 + Math.sin(clock * 0.5) * 90 + Math.sin(clock * 0.17) * 70;
    draw([pointer.lx, pointer.ly], Math.sin(clock * 0.9) * 0.004);
    if (raw > 250 && raw < 5000) {
      if (++slowStreak >= 3) { paused = true; run(); return; }
    } else {
      slowStreak = 0;
    }
    if (frames < 360 && raw < 200) {
      frames++;
      pace = pace * 0.95 + (small ? raw / 2 : raw) * 0.05;
      if (frames % 90 === 0 && pace > 24) field.soften(0.8);
    }
    scheduleNext();
  };

  const run = () => {
    const wanted = !!field && fieldReady && !still && !paused && !navPaused && near && visible && !stopped;
    const running = !!(frame || timer);
    if (wanted && !running) { previous = performance.now(); scheduleNext(); }
    if (!wanted && running) {
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      if (timer) { window.clearTimeout(timer); timer = 0; }
    }
    if (audio) audio.volume.gain.setTargetAtTime(listening && near && visible && !stopped ? 0.5 : 0, audio.context.currentTime, 0.6);
  };

  const ndcOf = (event: { clientX: number; clientY: number }): [number, number] | null => {
    const box = root.getBoundingClientRect();
    if (event.clientY < box.top || event.clientY > box.bottom) return null;
    return [((event.clientX - box.left) / Math.max(1, box.width)) * 2 - 1, 1 - ((event.clientY - box.top) / Math.max(1, box.height)) * 2];
  };
  const onScroll = () => { if (!frame && !timer) paint(); };
  const onVisibility = () => {
    visible = !document.hidden;
    run();
    if (visible && near && !frame && !timer) paint();
    if (visible && near) scheduleBoot();
  };
  const onPointer = (event: PointerEvent) => {
    const pos = ndcOf(event);
    if (!pos) return;
    pointer.x = pos[0];
    pointer.y = pos[1];
    pointer.moved = true;
    if (snow && field && event.pointerType === "mouse") {
      const target = event.target as Element | null;
      const onStone = !target?.closest("a, button") && field.hitStone(pos[0], pos[1]);
      if (onStone) root.dataset.stoneHover = "";
      else delete root.dataset.stoneHover;
    }
  };
  const triggerGreet = () => {
    field?.greetSanta();
    if (audio && listening) playChime(audio.context);
    if (!frame && !timer) paint();
  };
  const onClick = (event: MouseEvent) => {
    if (!snow || !field) return;
    const target = event.target as Element | null;
    if (target?.closest("a, button")) return;
    const pos = ndcOf(event);
    if (!pos || !field.hitStone(pos[0], pos[1])) return;
    triggerGreet();
    onStoneTap?.();
  };
  const resized = new ResizeObserver(() => { measure(); field?.resize(); if (!frame && !timer) paint(); });
  const seen = new IntersectionObserver((entries) => {
    near = entries.at(-1)!.isIntersecting;
    run();
    if (near && !frame && !timer) paint();
    if (near && visible) scheduleBoot();
  });
  const unwatch = watchAppearance((change) => { if (change === "theme") paint(); });
  measure();
  paint();
  resized.observe(root);
  resized.observe(stage);
  seen.observe(root);
  window.addEventListener("scroll", onScroll, { passive: true });
  document.addEventListener("visibilitychange", onVisibility);
  if (!still) window.addEventListener("pointermove", onPointer, { passive: true });
  if (snow) root.addEventListener("click", onClick);

  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  const cancelDeferredBoot = () => {
    if (bootTimer) { window.clearTimeout(bootTimer); bootTimer = 0; }
    if (bootIdle) { win.cancelIdleCallback?.(bootIdle); bootIdle = 0; }
    if (bootFrame) { cancelAnimationFrame(bootFrame); bootFrame = 0; }
  };
  const fold = () => {
    cancelDeferredBoot();
    fieldReady = false;
    field?.dispose();
    field = null;
    canvas?.remove();
    canvas = null;
    delete root.dataset.live;
    run();
  };
  const revealField = () => {
    if (!field || fieldReady || stopped || navPaused) return;
    fieldReady = true;
    paint();
    root.dataset.live = "";
    run();
  };
  const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
  const startFieldImport = () => {
    if (bootRequested || stopped || navPaused || saveData) return;
    bootRequested = true;
    void import("./field.ts").then(({ createField }) => {
      if (stopped) return;
      if (navPaused) {
        bootRequested = false;
        return;
      }
      canvas = document.createElement("canvas");
      canvas.addEventListener("webglcontextlost", () => { if (!stopped) { fold(); paint(); } });
      stage.append(canvas);
      field = createField(canvas, { small, still, snow });
      if (mobileShell) {
        // Yield a frame between buffer construction and first GLSL shader compile + draw so
        // touch input dispatches without hitting one combined 300-500ms Long Animation Frame.
        bootFrame = requestAnimationFrame(() => {
          bootFrame = 0;
          revealField();
        });
      } else {
        revealField();
      }
    }).catch(() => { if (!stopped) { fold(); paint(); } });
  };
  const scheduleBoot = () => {
    if (saveData || stopped || navPaused || bootRequested || field) return;
    if (!mobileShell) {
      startFieldImport();
      return;
    }
    if (bootTimer || bootIdle || !visible || !near) return;
    // Defer three.js (147 KB br) + WebGL init on mobile past the initial hydration/tap window so
    // cold bottom-tab switches never compete for 4G bandwidth or block on shader compilation.
    bootTimer = window.setTimeout(() => {
      bootTimer = 0;
      if (stopped || navPaused || !visible || !near) return;
      if (win.requestIdleCallback) {
        bootIdle = win.requestIdleCallback(() => {
          bootIdle = 0;
          if (!stopped && !navPaused && visible && near) startFieldImport();
        }, { timeout: 500 });
      } else {
        startFieldImport();
      }
    }, 700);
  };
  const unwatchNav = onNavigationActivity((pending) => {
    navPaused = pending;
    if (pending) {
      cancelDeferredBoot();
      run();
    } else if (field && !fieldReady) {
      revealField();
    } else {
      run();
      scheduleBoot();
    }
  });
  scheduleBoot();

  return {
    listen(on) {
      listening = on;
      if (on) { audio ??= createWind(); void audio.context.resume(); }
      run();
    },
    greet: triggerGreet,
    stop() {
      stopped = true;
      unwatchNav();
      run();
      unwatch();
      resized.disconnect();
      seen.disconnect();
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointermove", onPointer);
      root.removeEventListener("click", onClick);
      delete root.dataset.stoneHover;
      fold();
      void audio?.context.close();
    },
  };
}
