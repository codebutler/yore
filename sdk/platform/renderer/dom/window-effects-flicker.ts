// The Cyber FX panel build — DOM half. With the interlaced arrival, a window's
// frame lands first (the arrival effect draws an EMPTY panel), then each
// control inside flickers on by itself, staggered in reading order. Window
// policy (sdk/system/windows/internal/window-actions.ts) decides WHEN it runs;
// timing is ../flicker-schedule.ts. The Skia renderer does not realize it yet.
//
// Which elements count is decided here, from what the renderer realized:
// leaf content and interactive controls (by element kind / ARIA role), never
// large containers, never by which app owns the window. A control is the
// OUTERMOST match — a button flickers as one unit with its icon and label.
//
// Everything is temporary: `data-yore-flicker` plus two inline custom
// properties, removed on `animationend` (or a safety timeout), so nothing is
// left hidden and nothing runs once the sweep is over.

import { WINDOW_BODY_HOST_SELECTOR } from "./host-classes.ts";
import { FLICKER_MS, flickerSchedule, flickerSweepMs } from "../flicker-schedule.ts";

const ATTR = "data-yore-flicker";
const DELAY_PROP = "--yore-flicker-delay";
const DURATION_PROP = "--yore-flicker-duration";
/** Never walk more than this many controls — a huge document still arrives. */
const MAX_UNITS = 600;
/** How long a hold may wait for its arrival before giving the controls back. */
const HOLD_BACKSTOP_MS = 3000;

/** Element kinds and roles that are one flickering control. */
const UNIT_SELECTOR = [
  "button",
  "input",
  "select",
  "textarea",
  "label",
  "img",
  "canvas",
  "svg",
  "video",
  "iframe",
  "progress",
  "meter",
  "a[href]",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "li",
  "tr",
  '[role="button"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="slider"]',
  '[role="spinbutton"]',
  '[role="combobox"]',
  '[role="textbox"]',
  '[role="option"]',
  '[role="treeitem"]',
  '[role="row"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="link"]',
  '[role="listitem"]',
  '[role="img"]',
  '[role="progressbar"]',
].join(",");

/** Not rendered, or not ours to touch. */
const SKIP_TAGS = new Set(["STYLE", "SCRIPT", "TEMPLATE", "SLOT", "LINK", "META", "BR", "WBR"]);

// Stepped, not eased: off → on → dim → on. Each keyframe holds its value
// until the next (step-end), which reads as a tube catching rather than a fade.
const FLICKER_CSS = `
[${ATTR}="hold"] { opacity: 0 !important; }
[${ATTR}="on"] {
  animation: yore-flicker var(${DURATION_PROP}, ${FLICKER_MS}ms) step-end var(${DELAY_PROP}, 0ms) both !important;
}
[${ATTR}="appear"] {
  animation: yore-flicker-appear 1ms step-end var(${DELAY_PROP}, 0ms) both !important;
}
@keyframes yore-flicker {
  0% { opacity: 0; }
  20% { opacity: 1; }
  55% { opacity: 0.2; }
  75% { opacity: 1; }
  100% { opacity: 1; }
}
@keyframes yore-flicker-appear {
  0% { opacity: 0; }
  100% { opacity: 1; }
}
`;

let sheet: CSSStyleSheet | null = null;

function flickerSheet(): CSSStyleSheet {
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(FLICKER_CSS);
  }
  return sheet;
}

function adoptSheet(root: ShadowRoot): void {
  const own = flickerSheet();
  if (!root.adoptedStyleSheets.includes(own))
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, own];
}

function isEditable(el: Element): boolean {
  return el instanceof HTMLElement && el.isContentEditable;
}

/**
 * The outermost controls under `root`, in document order. Editable regions
 * are left alone: editors watch their own DOM, and an attribute written
 * inside one is an edit to them.
 */
function collectUnits(root: ShadowRoot): Element[] {
  const units: Element[] = [];
  const visit = (parent: ParentNode) => {
    for (const child of parent.children) {
      if (units.length >= MAX_UNITS) return;
      if (SKIP_TAGS.has(child.tagName) || isEditable(child)) continue;
      if (child.matches(UNIT_SELECTOR) || child.childElementCount === 0) {
        units.push(child);
        continue;
      }
      visit(child);
    }
  };
  visit(root);
  return units;
}

function styled(el: Element): el is HTMLElement | SVGElement {
  return el instanceof HTMLElement || el instanceof SVGElement;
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

const running = new WeakMap<ShadowRoot, ContentFlicker>();

function bodyRoots(frame: HTMLElement): ShadowRoot[] {
  const roots: ShadowRoot[] = [];
  for (const body of frame.querySelectorAll(WINDOW_BODY_HOST_SELECTOR))
    if (body.shadowRoot) roots.push(body.shadowRoot);
  return roots;
}

function flickerRoot(root: ShadowRoot, opts: ContentFlickerOptions): ContentFlicker {
  const scale = opts.scale ?? ((ms: number) => ms);
  const touched = new Set<Element>();
  let state: "idle" | "held" | "playing" | "done" = "idle";
  let settle: (() => void) | null = null;
  let safety: ReturnType<typeof setTimeout> | null = null;
  let frameLoop = 0;

  const onEnd = (event: Event) => {
    const target = event.composedPath()[0];
    if (!(target instanceof Element) || !touched.has(target)) return;
    if (!(event instanceof AnimationEvent)) return;
    if (event.animationName !== "yore-flicker" && event.animationName !== "yore-flicker-appear")
      return;
    clear(target);
    touched.delete(target);
    if (!touched.size) finish();
  };

  function finish() {
    if (state === "done") return;
    state = "done";
    for (const el of touched) clear(el);
    touched.clear();
    root.removeEventListener("animationend", onEnd);
    root.removeEventListener("animationcancel", onEnd);
    if (safety) clearTimeout(safety);
    safety = null;
    if (frameLoop) cancelAnimationFrame(frameLoop);
    frameLoop = 0;
    if (running.get(root) === flicker) running.delete(root);
    // One last damage report so a compositor shows the settled controls.
    opts.onFrame?.(root.host);
    settle?.();
    settle = null;
  }

  const flicker: ContentFlicker = {
    hold() {
      if (state !== "idle") return;
      state = "held";
      adoptSheet(root);
      // A hold is always followed by play or cancel; this is only the
      // backstop that keeps a lost caller from leaving a blank panel.
      safety = setTimeout(finish, scale(HOLD_BACKSTOP_MS));
      for (const unit of collectUnits(root)) {
        unit.setAttribute(ATTR, "hold");
        touched.add(unit);
      }
    },
    play() {
      if (state === "done" || state === "playing") return Promise.resolve();
      state = "playing";
      if (safety) clearTimeout(safety);
      safety = null;
      adoptSheet(root);
      const done = new Promise<void>((resolve) => {
        settle = resolve;
      });
      try {
        // Collect again: a view built after `hold` (setup runs after the
        // frame reveals) still flickers in.
        for (const unit of collectUnits(root)) touched.add(unit);
        const bounds = root.host.getBoundingClientRect();
        const visible: Element[] = [];
        for (const el of touched) {
          if (!el.isConnected || el.getRootNode() !== root) {
            clear(el);
            touched.delete(el);
            continue;
          }
          const box = el.getBoundingClientRect();
          const shown =
            box.width > 0 &&
            box.height > 0 &&
            box.right > bounds.left &&
            box.left < bounds.right &&
            box.bottom > bounds.top &&
            box.top < bounds.bottom;
          if (shown && styled(el)) visible.push(el);
          else {
            // Scrolled away or not laid out: no animation would ever end.
            clear(el);
            touched.delete(el);
          }
        }
        const slots = flickerSchedule(visible.map((el) => el.getBoundingClientRect()));
        if (!slots.length) {
          finish();
          return done;
        }
        root.addEventListener("animationend", onEnd);
        root.addEventListener("animationcancel", onEnd);
        const duration = scale(FLICKER_MS);
        for (const slot of slots) {
          const el = visible[slot.index] as HTMLElement | SVGElement;
          el.style.setProperty(DELAY_PROP, `${scale(slot.delay)}ms`);
          el.style.setProperty(DURATION_PROP, `${duration}ms`);
          el.setAttribute(ATTR, slot.animate ? "on" : "appear");
        }
        safety = setTimeout(finish, scale(flickerSweepMs(slots)) + 500);
        if (opts.onFrame) {
          const report = opts.onFrame;
          const tick = () => {
            if (state !== "playing") return;
            report(root.host);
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
  return flicker;
}

/**
 * Prepare the panel build for a window's frame element. Returns null when a
 * build is already running for its content (a second reveal of the same
 * arrival must not re-hide controls that just came on) or it has no content.
 */
export function windowContentFlicker(
  frame: HTMLElement,
  opts: ContentFlickerOptions = {},
): ContentFlicker | null {
  const roots = bodyRoots(frame).filter((root) => !running.has(root));
  if (!roots.length) return null;
  const parts = roots.map((root) => {
    const part = flickerRoot(root, opts);
    running.set(root, part);
    return part;
  });
  return {
    hold: () => {
      for (const part of parts) part.hold();
    },
    play: async () => {
      await Promise.all(
        parts.map((part) =>
          part.play().catch(() => {
            part.cancel();
          }),
        ),
      );
    },
    cancel: () => {
      for (const part of parts) part.cancel();
    },
  };
}
