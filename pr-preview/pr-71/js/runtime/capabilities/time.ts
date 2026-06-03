// pc-os/time — wall-clock + scheduling exposed to app compartments via the SES
// module map. The SES compartment has NO host timers (globals = {console}: no
// setTimeout / setInterval / requestAnimationFrame), so apps that tick (Clock,
// Calendar) or animate (screensavers, Canvas effects, games) reach them through
// this curated facade. The callbacks run IN the app compartment; the host loop
// hands them only a number (a timestamp) — no DOM/window handle crosses the
// membrane, so this opens no escape (a controlled capability, like pc-os/menu).
//
// Host-instantiated (uses host setInterval/rAF/Date) → NOT headless-importable;
// verified in the browser (canvas-anim-e2e), like pc-os/vfs.
//
//   const ms = now();                       // pinned-year wall-clock, epoch ms
//   const stop = interval(1000, () => …);   // tick; stop() clears it
//   const stop = frame((t) => { …; canvas.redraw(); });  // rAF loop
//   const cancel = timeout(100, () => …);   // one-shot timer; cancel() clears it
import { now as nowDate } from "/legacy/time.js";

// Current wall-clock as epoch milliseconds (the year is pinned by js/time.js —
// the site reads as 2003). Returns a NUMBER, not a host Date, so no host object
// crosses the membrane; the app builds its own Date(now()) if it needs one.
export function now(): number {
  return nowDate().getTime();
}

// Repeating timer. `fn` runs every `ms`; the returned function cancels it. A
// throw in `fn` is caught + logged so one bad tick can't kill the host loop.
export function interval(ms: number, fn: () => void): () => void {
  const id = setInterval(() => {
    try {
      fn();
    } catch (err) {
      console.error("[pc-os/time] interval handler threw", err);
    }
  }, ms);
  return () => clearInterval(id);
}

// One-shot timer. `fn` runs once after `ms`; the returned function cancels it.
// Mirrors the interval() contract but fires exactly once.
export function timeout(ms: number, fn: () => void): () => void {
  const id = setTimeout(() => {
    try {
      fn();
    } catch (err) {
      console.error("[pc-os/time] timeout handler threw", err);
    }
  }, ms);
  return () => clearTimeout(id);
}

// Animation-frame loop. `fn(t)` runs once per frame with the frame timestamp
// (ms, a number); the returned function stops the loop. The app typically
// updates state from `t` and calls a Canvas controller's redraw(). Apps MUST
// cancel on teardown (e.g. onCleanup) — the loop runs until cancelled.
export function frame(fn: (t: number) => void): () => void {
  let raf = 0;
  let stopped = false;
  const loop = (t: number): void => {
    if (stopped) return;
    try {
      fn(t);
    } catch (err) {
      console.error("[pc-os/time] frame handler threw", err);
    }
    if (!stopped) raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
  return () => {
    stopped = true;
    cancelAnimationFrame(raf);
  };
}
