// Global hover-tooltip manager. Any element carrying `data-tooltip="…"`
// gets a styled tooltip above it after a small delay; hides instantly on
// leave. Single shared <div> appended to <body>, positioned per-target.
//
// This replaces native browser title-attr tooltips for elements that opt
// in — the native ones are slow (~700ms) and unstyled. Elements should
// still set a matching `title` / `aria-label` for accessibility — the
// data-tooltip is the visible cue, the title/label is the SR cue.
//
// Imported eagerly from index.js so the listeners are live before any
// app windows mount.
//
// Tooltips are a pointer-HOVER affordance: there is no hover on a touch
// device, and worse, a tap fires pointerover with no matching pointerout,
// so a tooltip triggered during a touch interaction sticks open and
// overlaps app content (toolbars, etc.). So they are suppressed entirely
// on mobile/touch — see shouldShow().

import { isMobile } from "./mobile.ts";
import { setTooltipProvider } from "../sdk/gui/internal/legacy/widget.ts";
import { setWidgetTooltipProvider } from "../sdk/platform/renderer/dom-renderer.ts";

// Micro-sheet for the shared `.yore-tooltip` floater. The tooltip is
// desktop-wide chrome owned by this module, not by any individual control.
// It is adopted once alongside installTooltipManager()'s one-time setup.
const TOOLTIP_CSS = `
/* Shared custom hover tooltip — used by any element carrying
   \`data-tooltip\`. Managed by js/tooltip.js; single shared element
   appended to <body>; JS positions it above (or below, if clipped) the
   hovered target. Replaces native title-attr tooltips where opted in
   so we control timing + styling. */
.yore-tooltip {
    position: fixed;
    z-index: 1100; /* above taskbar (1000), below modals/saver */
    padding: 3px 8px;
    border: 1px solid rgb(var(--c-accent) / 0.6);
    background: var(--bg-window);
    box-shadow: 1px 1px 0 rgb(var(--c-accent) / 0.25);
    font-family: "VT323", monospace;
    font-size: 12px;
    letter-spacing: 0.02em;
    color: rgb(var(--c-fg) / 0.95);
    max-width: 280px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    pointer-events: none;
    opacity: 0;
    transform: translateY(2px);
    transition:
        opacity 90ms ease-out,
        transform 90ms ease-out;
}
.yore-tooltip.open {
    opacity: 1;
    transform: translateY(0);
}
/* While measuring (before final placement), keep the element invisible
   AND off-screen so the unpositioned first frame doesn't flash in the
   corner. opacity-suppress preserves the .open class's fade-in once
   measuring is done and the class is removed. */
.yore-tooltip.measuring {
    left: -10000px !important;
    top: -10000px !important;
    opacity: 0 !important;
    transition: none;
}
`;

// A tooltip target element, carrying the per-element API's expandos (see
// tooltip() below). The legacy data-tooltip scraper path leaves them unset.
type TooltipTarget = HTMLElement & {
  __cbTooltip?: string | null;
  __cbTooltipWired?: boolean;
  __cbTooltipDispose?: () => void;
};

let tooltipEl: HTMLDivElement | null = null;
let tooltipShowTimer: ReturnType<typeof setTimeout> | 0 = 0;
let currentTarget: TooltipTarget | null = null;
const SHOW_DELAY_MS = 350;
const GAP_PX = 6;

// Tooltips are hover chrome — only meaningful with a fine (mouse) pointer.
// On touch/mobile they never show (and would otherwise get stuck open).
function shouldShow() {
  return !isMobile();
}

function ensureEl() {
  if (tooltipEl) return tooltipEl;
  tooltipEl = document.createElement("div");
  tooltipEl.className = "yore-tooltip";
  document.body.appendChild(tooltipEl);
  return tooltipEl;
}

function tooltipText(target: TooltipTarget) {
  // The proper API stashes text on the element; the legacy global scraper
  // reads the data-tooltip attribute. Support both from one place.
  return target.__cbTooltip != null ? target.__cbTooltip : target.dataset.tooltip;
}

function place(target: TooltipTarget) {
  if (!target.isConnected) return hideNow();
  const el = ensureEl();
  const text = tooltipText(target);
  if (!text) return hideNow();
  el.textContent = text;
  // Measure invisibly, then snap into the final position so the first
  // paint never lands in the corner.
  el.classList.add("measuring");
  el.classList.add("open");
  const r = target.getBoundingClientRect();
  const tw = el.offsetWidth;
  const th = el.offsetHeight;
  // Default position: above the target, horizontally centered. If that
  // pushes the tooltip off the top of the viewport (e.g. for elements
  // near the top of the screen), flip below.
  let left = r.left + r.width / 2 - tw / 2;
  left = Math.max(4, Math.min(window.innerWidth - tw - 4, left));
  let top = r.top - th - GAP_PX;
  if (top < 4) top = r.bottom + GAP_PX;
  el.style.left = left + "px";
  el.style.top = top + "px";
  el.classList.remove("measuring");
}

function hideNow() {
  if (tooltipShowTimer) {
    clearTimeout(tooltipShowTimer);
    tooltipShowTimer = 0;
  }
  if (tooltipEl) tooltipEl.classList.remove("open");
  currentTarget = null;
}

/** Viewport-point tooltip for engine content (Gecko title/tooltip listener). */
export function showTooltipAt(x: number, y: number, text: string): void {
  if (!shouldShow() || !text) {
    hideNow();
    return;
  }
  const el = ensureEl();
  el.textContent = text;
  el.classList.add("measuring");
  el.classList.add("open");
  const tw = el.offsetWidth;
  const th = el.offsetHeight;
  let left = x - tw / 2;
  left = Math.max(4, Math.min(window.innerWidth - tw - 4, left));
  let top = y - th - GAP_PX;
  if (top < 4) top = y + GAP_PX;
  el.style.left = left + "px";
  el.style.top = top + "px";
  el.classList.remove("measuring");
  currentTarget = null;
}

export function hideTooltip(): void {
  hideNow();
}

// If the tooltip is currently showing for `target`, refresh its text
// in-place from target.dataset.tooltip. Used by sources whose label
// changes live (e.g. Amp's now-playing title) so updates don't wait
// for a re-hover.
export function refreshIfShowing(target: TooltipTarget) {
  if (currentTarget !== target || !tooltipEl) return;
  if (!tooltipEl.classList.contains("open")) return;
  tooltipEl.textContent = tooltipText(target) || "";
}

// Proper per-element tooltip API. Replaces the `data-tooltip` + global
// scraper pattern for elements that live inside a shadow root: the global
// pointerover delegate can't see them (events retarget to the shadow host),
// so behavior is wired directly on the element instead.
//
//   tooltip(btn, 'Save');        // set / update
//   tooltip(btn, null);          // clear (text only; listeners stay)
//   const off = tooltip(btn, 'Save'); off();   // fully unwire
//
// Idempotent: calling again with new text just updates it. Listeners are
// attached once per element. The shared popup <div> and placement logic are
// reused, so styling matches the legacy path exactly.
// Accepts a platform `HTMLElement` handle too, so a DOM-free caller (a toy game's raw
// toolbar button built with `document.createElement`) can attach a tooltip without unwrapping
// the element itself — the `.raw` reach lives here, at the DOM boundary.
export function tooltip(el: TooltipTarget | null | undefined, text: string | null) {
  if (!el) return () => {};
  el.__cbTooltip = text == null ? null : String(text);
  if (currentTarget === el) refreshIfShowing(el);
  if (el.__cbTooltipWired) return el.__cbTooltipDispose;
  el.__cbTooltipWired = true;
  const onEnter = () => {
    if (!shouldShow()) return;
    if (el.__cbTooltip == null) return;
    hideNow();
    currentTarget = el;
    tooltipShowTimer = setTimeout(() => place(el), SHOW_DELAY_MS);
  };
  const onLeave = (e: PointerEvent) => {
    if (currentTarget !== el) return;
    if (e.relatedTarget && el.contains(e.relatedTarget as Node)) return;
    hideNow();
  };
  el.addEventListener("pointerenter", onEnter);
  el.addEventListener("pointerleave", onLeave);
  el.addEventListener("pointerdown", hideNow);
  const dispose = () => {
    el.removeEventListener("pointerenter", onEnter);
    el.removeEventListener("pointerleave", onLeave);
    el.removeEventListener("pointerdown", hideNow);
    el.__cbTooltipWired = false;
    el.__cbTooltip = null;
    if (currentTarget === el) hideNow();
  };
  el.__cbTooltipDispose = dispose;
  return dispose;
}

// Register both widget generations here: transitional toolkit Widgets hand us
// their native host, while retained widgets route content state through the DOM
// renderer. One early owner keeps shell tooltips working on a cold boot, before
// the first app window imports gui-app.ts.
setTooltipProvider((element, text) => void tooltip(element, text));
setWidgetTooltipProvider((element, text) => tooltip(element, text));

let installed = false;
export function installTooltipManager() {
  if (installed) return;
  installed = true;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(TOOLTIP_CSS);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  document.addEventListener("pointerover", (e) => {
    if (!shouldShow()) return;
    const tgt = e.target;
    const t = tgt instanceof Element ? tgt.closest("[data-tooltip]") : null;
    if (!(t instanceof HTMLElement)) return;
    if (t === currentTarget) return;
    hideNow();
    currentTarget = t;
    tooltipShowTimer = setTimeout(() => place(t), SHOW_DELAY_MS);
  });
  document.addEventListener("pointerout", (e) => {
    const tgt = e.target;
    const t = tgt instanceof Element ? tgt.closest("[data-tooltip]") : null;
    if (!(t instanceof HTMLElement) || t !== currentTarget) return;
    // Suppress flicker when the pointer crosses between children of the
    // same target (relatedTarget stays inside).
    if (e.relatedTarget && t.contains(e.relatedTarget as Node)) return;
    hideNow();
  });
  // Any click that dismisses the trigger (drag, menu open, app launch)
  // should drop the tooltip immediately.
  document.addEventListener("pointerdown", hideNow, true);
}

installTooltipManager();
