// The Cyber FX panel build — DOM realization. Shared window policy
// (sdk/gui/internal/panel-build.ts) decides which widgets are the controls and
// their reading-order schedule; this module only hides those widgets'
// elements before the arrival is captured and then plays the shared stepped
// keyframes (../flicker-schedule.ts) on each.
//
// Everything is temporary: `data-yore-flicker` plus two inline custom
// properties, removed on `animationend` (or a safety timeout), so nothing is
// left hidden and nothing runs once the sweep is over.

import type { PanelBuild } from "../window-effects-contract.ts";
import type { WidgetId } from "../../../gui/widget-kernel.ts";
import { FLICKER_KEYFRAMES, FLICKER_MS, flickerSweepMs } from "../flicker-schedule.ts";
import { realizedElement } from "./realized-widgets.ts";

const ATTR = "data-yore-flicker";
const DELAY_PROP = "--yore-flicker-delay";
const DURATION_PROP = "--yore-flicker-duration";
/** How long a hold may wait for its arrival before giving the controls back. */
const HOLD_BACKSTOP_MS = 3000;

const keyframes = FLICKER_KEYFRAMES.map(
  (frame) => `  ${Math.round(frame.at * 100)}% { opacity: ${frame.opacity}; }`,
).join("\n");

// `step-end`: each keyframe holds its value until the next one.
const FLICKER_CSS = `
[${ATTR}="hold"] { opacity: 0 !important; }
[${ATTR}="on"] {
  animation: yore-flicker var(${DURATION_PROP}, ${FLICKER_MS}ms) step-end var(${DELAY_PROP}, 0ms) both !important;
}
[${ATTR}="appear"] {
  animation: yore-flicker-appear 1ms step-end var(${DELAY_PROP}, 0ms) both !important;
}
@keyframes yore-flicker {
${keyframes}
  100% { opacity: 1; }
}
@keyframes yore-flicker-appear {
  0% { opacity: 0; }
  100% { opacity: 1; }
}
`;

let sheet: CSSStyleSheet | null = null;

function adoptSheet(root: Document | ShadowRoot): void {
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(FLICKER_CSS);
  }
  if (!root.adoptedStyleSheets.includes(sheet))
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
}

function styled(el: Element): el is HTMLElement | SVGElement {
  return el instanceof HTMLElement || el instanceof SVGElement;
}

function rootOf(el: Element): Document | ShadowRoot | null {
  const root = el.getRootNode();
  return root instanceof ShadowRoot || root instanceof Document ? root : null;
}

function clear(el: Element): void {
  el.removeAttribute(ATTR);
  if (styled(el)) {
    el.style.removeProperty(DELAY_PROP);
    el.style.removeProperty(DURATION_PROP);
  }
}

export interface ContentFlickerOptions {
  /** Scale a base duration (cbAnim slow-mo); identity when absent. */
  readonly scale?: (ms: number) => number;
  /** Called every frame while the sweep runs (compositor damage). */
  readonly onFrame?: (host: Element) => void;
}

/** One window's hold-then-sweep. `play` and `cancel` are both idempotent. */
export interface ContentFlicker {
  /** Hide the controls now (before the arrival snapshot). */
  readonly hold: () => void;
  /** Flicker them in; resolves when the sweep is over and all is clean. */
  readonly play: () => Promise<void>;
  /** Put everything back at full opacity immediately. */
  readonly cancel: () => void;
}

const running = new WeakMap<HTMLElement, ContentFlicker>();

/**
 * Realize `build` on a window's frame element. Returns null when a build is
 * already running for that window (a second reveal of the same arrival must
 * not re-hide controls that just came on).
 */
export function windowContentFlicker(
  frame: HTMLElement,
  build: PanelBuild,
  opts: ContentFlickerOptions = {},
): ContentFlicker | null {
  if (running.has(frame)) return null;
  const scale = opts.scale ?? ((ms: number) => ms);
  const touched = new Set<Element>();
  let state: "idle" | "held" | "playing" | "done" = "idle";
  let settle: (() => void) | null = null;
  let safety: ReturnType<typeof setTimeout> | null = null;
  let frameLoop = 0;

  /** The element realizing `id`, when it is inside this window. */
  const elementOf = (id: WidgetId): Element | null => {
    const el = realizedElement(id);
    for (let node: Node | null = el; node; ) {
      if (node === frame) return el;
      node = node.parentNode instanceof ShadowRoot ? node.parentNode.host : node.parentNode;
    }
    return null;
  };

  const onEnd = (event: Event) => {
    const target = event.currentTarget;
    if (!(target instanceof Element) || !touched.has(target)) return;
    if (!(event instanceof AnimationEvent) || event.target !== target) return;
    if (event.animationName !== "yore-flicker" && event.animationName !== "yore-flicker-appear")
      return;
    release(target);
    if (!touched.size) finish();
  };

  function release(el: Element) {
    clear(el);
    el.removeEventListener("animationend", onEnd);
    el.removeEventListener("animationcancel", onEnd);
    touched.delete(el);
  }

  function finish() {
    if (state === "done") return;
    state = "done";
    for (const el of touched) release(el);
    if (safety) clearTimeout(safety);
    safety = null;
    if (frameLoop) cancelAnimationFrame(frameLoop);
    frameLoop = 0;
    if (running.get(frame) === flicker) running.delete(frame);
    // One last damage report so a compositor shows the settled controls.
    opts.onFrame?.(frame);
    settle?.();
    settle = null;
  }

  const flicker: ContentFlicker = {
    hold() {
      if (state !== "idle") return;
      state = "held";
      // A hold is always followed by play or cancel; this is only the
      // backstop that keeps a lost caller from leaving a blank panel.
      safety = setTimeout(finish, scale(HOLD_BACKSTOP_MS));
      for (const id of build.units()) {
        const el = elementOf(id);
        const root = el && rootOf(el);
        if (!el || !root) continue;
        adoptSheet(root);
        el.setAttribute(ATTR, "hold");
        touched.add(el);
      }
    },
    play() {
      if (state === "done" || state === "playing") return Promise.resolve();
      state = "playing";
      if (safety) clearTimeout(safety);
      safety = null;
      const done = new Promise<void>((resolve) => {
        settle = resolve;
      });
      try {
        const steps = build.steps();
        const scheduled = new Set<Element>();
        const duration = scale(FLICKER_MS);
        for (const step of steps) {
          const el = elementOf(step.id);
          const root = el && rootOf(el);
          if (!el || !root || !styled(el)) continue;
          adoptSheet(root);
          scheduled.add(el);
          touched.add(el);
          el.addEventListener("animationend", onEnd);
          el.addEventListener("animationcancel", onEnd);
          el.style.setProperty(DELAY_PROP, `${scale(step.delay)}ms`);
          el.style.setProperty(DURATION_PROP, `${duration}ms`);
          el.setAttribute(ATTR, step.animate ? "on" : "appear");
        }
        // Held but not in the sweep (scrolled away, gone): show at once.
        for (const el of touched) if (!scheduled.has(el)) release(el);
        if (!touched.size) {
          finish();
          return done;
        }
        safety = setTimeout(finish, scale(flickerSweepMs(steps)) + 500);
        if (opts.onFrame) {
          const report = opts.onFrame;
          const tick = () => {
            if (state !== "playing") return;
            report(frame);
            frameLoop = requestAnimationFrame(tick);
          };
          frameLoop = requestAnimationFrame(tick);
        }
      } catch (err) {
        finish();
        throw err;
      }
      return done;
    },
    cancel: () => finish(),
  };
  running.set(frame, flicker);
  return flicker;
}
