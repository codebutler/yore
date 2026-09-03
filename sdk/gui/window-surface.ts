// window-surface.ts — a plain-element reproduction of the `yore-window` custom
// element (js/components/yore-window.js) as a toolkit widget.
//
// Phase 3a of the shell-migration epic. This file is a NON-BREAKING
// foundation: nothing in the app constructs a `WindowSurface` yet — no
// `mountWindow` call site is touched, `app-mount.js` is untouched, and
// `<yore-window>` keeps running the real desktop. `WindowSurface` exists so
// Phase 3c can swap `mountWindow`'s DOM backend from the custom element to
// this class without changing any app-facing API (`setKeyHandler`, `$root`,
// `setTitle`, `setBodySize`, `applyHeight`, `activate`, `toggleCollapse` all
// keep their exact yore-window signatures/semantics — see each method's doc
// comment for the one-line diff against the original).
//
// ── Window vs. floating-layer mount ──
// Retained popovers are fixed and renderer-portaled to the document boundary
// so they escape a window's stacking context. A yore-window is the opposite:
// `position: absolute` inside `#content` (the desktop
// surface), sharing that container's stacking context with every other
// window and the desktop background/icons. `WindowSurface` therefore extends
// `Box` and shares only `floating-layer.ts`'s z-band vocabulary, which tracks
// yore-window's own scheme (desktop 10,
// sticky 50, windowBase 100, alwaysOnTop 700, modal 800, taskbar 1000) —
// reusing the table instead of restating the numbers a third time.
//
// ── Cluster docking is OUT OF SCOPE (Phase 3b) ──
// yore-window.js's module-level cluster/dock helpers (reflowCluster,
// placeDocked, findDockTarget, ensureDefaultDocks, columnMembersFor, …) are
// NOT ported here. `WindowSurfaceOptions` still accepts `group`/`groupLead`/
// `dockTo`/`dockSide`/`dockAlign` and stamps them as `data-*` attributes so a
// later 3b cluster-layout pass has something to read, but no docking/reflow
// logic runs — a WindowSurface never repositions a sibling.
//
// ── Mechanics only — policy is INJECTED (#627 / #874 W2) ──
// This file used to import `js/` six ways (window-manager, window-actions,
// cluster, wobbly, html-canvas, snap-prefs) so its buttons and gestures could
// call the program layer directly — the toolkit depending UPWARD on policy,
// in the one file the epic's layering cares most about. That is inverted:
//   - The titlebar buttons emit INTENTS (`onCloseIntent`/`onMinimizeIntent`/
//     `onMaximizeIntent`/`onCollapseIntent`/`onSnapMenuIntent`), and a
//     pointerdown in the frame emits `onActivateIntent`. The frame reports
//     that the button was pressed; it does NOT decide what "close" means.
//   - Drag/resize are VALUE events (`onDragStart`/`onDragMove`/`onDragEnd`,
//     `onResizeStart`/`onResizeMove`/`onResizeEnd` — frames/points, never a
//     PointerEvent), plus the platform handle's `onGeomSettled` at settle.
//   - The policies a gesture consults are injected (`setDragClamp`,
//     `setSnapToGrid`), and the z counters live with the binder (it assigns
//     through `.z()`).
// The policy layer binds all of it AT MOUNT TIME: `js/app-mount.ts`'s
// `doMountWindow` calls `bindWindowFrameActions` (js/window-actions.ts),
// `bindClusterDrag` (js/window-manager/cluster.ts, grouped windows only) and
// `bindWindowFrame` (js/window-manager/index.ts — z, registry, activation,
// drag clamp, snap pref, wobble decoration). An unbound WindowSurface is
// pure chrome: buttons emit into the void, drags move the window unclamped
// and unsnapped, nothing registers with the WM.
//
// ── Fade-in ──
// yore-window relies on TWO cooperating class pairs: the generic `.fade-in`
// utility (js/base-sheet.js — opacity 0 + scale(0.98) → `.visible` triggers
// the transition to opacity 1 / scale(1)) and yore-window.css's OWN base
// `opacity: 0` + a `.fade-in.visible:not(.active)` dim-to-0.92 override for
// inactive windows. Reproduced verbatim in `FRAME_CSS` below, keyed on
// `.yore-window` instead of the `yore-window` tag. `.visible` is deliberately
// NOT added automatically anywhere in this file — exactly like yore-window,
// where `app-mount.js` (not the element itself) decides when to flip it
// (fonts-loaded batch reveal vs. immediate post-boot reveal). The `el`
// field is public, so the same `el.classList.add("visible")` line that
// drives a yore-window today drives a WindowSurface unchanged.

import { Icon, Span as TitleSpan } from "./toolkit.ts";
import { Box } from "./internal/legacy/box.ts";
import { Widget, type ClickInfo } from "./internal/legacy/widget.ts";
import { WidgetNode } from "./widget-kernel.ts";
import { Z_BANDS, type ZBand } from "./floating-layer.ts";
import { snapToCell } from "./drag-math.ts";
import {
  adoptMicroSheet,
  toggleRootClass,
  type DelegatedEvent,
  type DelegatedTarget,
  type Dispose,
} from "../platform/dom.ts";
import {
  windowHandle,
  desktopRoot,
  type FrameRect,
  type TitleEditOpts,
  type WindowHandle,
} from "../platform/window.ts";

// Desktop grid unit. Mirrors js/state.js's `CELL` (10) — a pure, effectively
// frozen constant, so it's hardcoded here rather than injected.
// Whether a gesture snaps to it at all is POLICY, injected via
// `setSnapToGrid` (the live Appearance pref).
const CELL = 10;
const SETTLE_MS = 200;

function listen(element: HTMLElement, event: string, handler: (event: Event) => void): Dispose {
  element.addEventListener(event, handler);
  return () => element.removeEventListener(event, handler);
}

function listenDelegated(
  element: HTMLElement,
  event: string,
  handler: (target: DelegatedTarget, event: DelegatedEvent) => void,
  opts?: { capture?: boolean },
): Dispose {
  const listener = (nativeEvent: Event) => {
    const path = nativeEvent.composedPath();
    const mouse = nativeEvent as MouseEvent;
    const target: DelegatedTarget = {
      closest: (selector) =>
        path.some((candidate) => candidate instanceof Element && candidate.matches(selector)),
      dataOf: (selector, key) => {
        const match = path.find(
          (candidate) => candidate instanceof Element && candidate.matches(selector),
        );
        return match instanceof HTMLElement ? (match.dataset[key] ?? null) : null;
      },
    };
    handler(target, {
      x: mouse.clientX,
      y: mouse.clientY,
      shift: mouse.shiftKey,
      alt: mouse.altKey,
      preventDefault: () => nativeEvent.preventDefault(),
      stopPropagation: () => nativeEvent.stopPropagation(),
    });
  };
  const capture = !!opts?.capture;
  element.addEventListener(event, listener, capture);
  return () => element.removeEventListener(event, listener, capture);
}

function adoptWhenRooted(element: HTMLElement, css: string): Dispose {
  const observer = new ResizeObserver(() => {
    if (adoptMicroSheet(element, css)) observer.disconnect();
  });
  observer.observe(element);
  return () => observer.disconnect();
}

function setLeadingText(element: HTMLElement, text: string): void {
  const first = element.firstChild;
  if (first?.nodeType === Node.TEXT_NODE) first.nodeValue = text;
  else element.insertBefore(document.createTextNode(text), first);
}

function leadingText(element: HTMLElement): string {
  const first = element.firstChild;
  return first?.nodeType === Node.TEXT_NODE ? (first.nodeValue ?? "") : "";
}

function selectLeadingText(element: HTMLElement): void {
  const first = element.firstChild;
  if (first?.nodeType !== Node.TEXT_NODE) return;
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(first);
  selection.removeAllRanges();
  selection.addRange(range);
}

// The `_keyHandler` expando `js/window-manager/index.js` reads/writes
// directly off a raw window DOM element (found via `WINDOW_SEL`) — same
// shape a real `<yore-window>` carries. Declared once here rather than an
// inline cast at each use site.
type WindowElement = HTMLElement & {
  _keyHandler?: ((e: KeyboardEvent) => boolean | void) | null;
};

// ── Value-event plumbing (Decision 2, #874 W2) ──
// A minimal per-event listener list. Deliberately not sdk/gui/reactive.ts's
// signal machinery — these are discrete occurrences, not state, and the
// binders (js/window-manager, js/window-actions, cluster) subscribe exactly
// once at mount. `size` is exposed so a hot path (per-pointermove drag
// events) can skip building its payload when nothing is bound — the
// overwhelmingly common ungrouped-window case.
type Listener<T> = (v: T) => void;
class FrameEvent<T> {
  private fns = new Set<Listener<T>>();
  listen(fn: Listener<T>): Dispose {
    this.fns.add(fn);
    return () => this.fns.delete(fn);
  }
  emit(v: T): void {
    for (const fn of this.fns) fn(v);
  }
  get size(): number {
    return this.fns.size;
  }
}

/** Drag-gesture start payload: the grab point (client px) + the frame at
 *  gesture start. Values only — never a PointerEvent. */
export interface DragStartInfo {
  pointer: { x: number; y: number };
  frame: FrameRect;
}
/** Per-move payload: the frame as APPLIED (post-clamp, post-elastic) and its
 *  delta from the gesture-start frame — the clamped delta, so a policy
 *  carrying sibling windows moves them exactly as far as the head really
 *  moved ("clamping the lead clamps the whole cluster"). */
export interface DragMoveInfo {
  frame: FrameRect;
  delta: { x: number; y: number };
}
/** Gesture-end payload: the settled frame (post release-snap). */
export interface GestureEndInfo {
  frame: FrameRect;
}

// Glyph mask URLs resolved against THIS module (mirrors surface.ts's
// CHECK_ICON) so they work under the /pc/ subpath.
const CLOSE_ICON = new URL("../../img/icons/pixelarticons/close.svg", import.meta.url).href;
const MAXIMIZE_ICON = new URL("../../img/icons/hackernoon/regular/expand.svg", import.meta.url)
  .href;

// ── Frame chrome CSS ──
// Pixel values copied verbatim from css/yore-window.css so a WindowSurface's
// resting frame is a byte-for-byte visual match (see the verification
// harness / png-diff). This is TOOLKIT-tier code (sdk/gui/, not
// js/apps/**), and WindowSurface adopts it privately: the few things inline
// fluent styles can't express
// (pseudo-elements for the button glyphs, the dark-mode media query for the
// resize-handle SVG, `:not(.active)`/`:hover` combinators). Keyed on
// `.yore-window*` classes instead of the `yore-window` tag so this sheet is
// inert wherever a real yore-window (or nothing) is on screen.
const FRAME_CSS = `
.yore-window.fade-in {
  opacity: 0;
  transform: scale(0.98);
  transition: opacity 0.5s ease, transform 0.5s ease, background 0.2s ease;
}
.yore-window.fade-in.visible {
  opacity: 1;
  transform: scale(1);
}
.yore-window.fade-in.visible:not(.active) {
  opacity: 0.92;
}
.yore-window.minimized {
  /* !important: the frame's display:flex is set INLINE at construction
   * (flexCol), so a plain display:none here silently loses — a window
   * mounted with minimized:true (Amp's Sequencer) rendered visible while
   * carrying the class. Classic yore-window had no inline display, so its
   * plain rule worked; here the override is mandatory. */
  display: none !important;
}
.yore-window.settling {
  transition:
    transform 0.16s cubic-bezier(0.2, 0.85, 0.3, 1),
    width 0.16s cubic-bezier(0.2, 0.85, 0.3, 1),
    opacity 0.5s ease;
}
yore-titlebar {
  cursor: var(--cursor-grab);
  touch-action: none;
}
yore-titlebar:active {
  cursor: var(--cursor-grabbing);
}
.yore-window:not(.active) yore-titlebar {
  background: none !important;
}
:is(yore-close, yore-minimize, yore-maximize, yore-collapse) {
  display: block;
  position: relative;
  flex: 0 0 auto;
  cursor: var(--cursor-pointer);
}
:is(yore-close, yore-minimize, yore-maximize, yore-collapse):active {
  background: color-mix(in srgb, rgb(var(--c-fg)) 10%, var(--bg-button));
}
:is(yore-close, yore-minimize, yore-maximize, yore-collapse)::after,
:is(yore-close, yore-minimize, yore-maximize, yore-collapse)::before {
  content: "";
  position: absolute;
  opacity: 0;
  transition: opacity 0.15s ease;
}
:is(yore-close, yore-minimize, yore-maximize, yore-collapse):hover::after {
  opacity: 1;
}
yore-close::after {
  inset: 0;
  background-color: rgb(var(--c-fg));
  mask: url(${CLOSE_ICON}) center/contain no-repeat;
  -webkit-mask: url(${CLOSE_ICON}) center/contain no-repeat;
}
yore-minimize::after {
  left: 2px;
  right: 2px;
  bottom: 1px;
  height: 1px;
  background: currentColor;
}
yore-maximize::after {
  inset: 1px;
  background-color: currentColor;
  mask: url(${MAXIMIZE_ICON}) center/contain no-repeat;
  -webkit-mask: url(${MAXIMIZE_ICON}) center/contain no-repeat;
}
yore-collapse::after {
  left: 2px;
  right: 2px;
  top: 50%;
  height: 1px;
  background: currentColor;
  transform: translateY(-50%);
}
.yore-window.collapsed yore-collapse::after {
  display: none;
}
.yore-window.collapsed yore-collapse::before {
  left: 2px;
  right: 2px;
  top: 50%;
  height: 1px;
  background: transparent;
  transform: translateY(-50%);
  box-shadow: 0 -2px 0 currentColor, 0 2px 0 currentColor;
}
.yore-window.collapsed yore-collapse:hover::before {
  opacity: 1;
}
yore-resize {
  touch-action: none;
  background-repeat: no-repeat;
  background-position: center;
  background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><path stroke='%23284870' stroke-opacity='0.6' stroke-width='1' fill='none' d='M2 9 L9 2 M5 9 L9 5 M8 9 L9 8'/></svg>");
}
@media (prefers-color-scheme: dark) {
  yore-resize {
    background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><path stroke='%23a0c8ff' stroke-opacity='0.5' stroke-width='1' fill='none' d='M2 9 L9 2 M5 9 L9 5 M8 9 L9 8'/></svg>");
  }
}
.yore-window.collapsed yore-resize,
.yore-window.maximized yore-resize {
  display: none;
}

/* ── Paper skin (skin="paper") — the .active-dependent frame chrome ──
 * The static half of the paper skin (compact titlebar metrics, the accent-
 * tinted close button, the centered title pill) is applied INLINE at
 * construction time above (the isPaper/compact branches) — inline style
 * always wins over a stylesheet rule, so those can't live here. What genuinely
 * belongs in CSS is the part that depends on the .active class, which only
 * exists at runtime (drag/focus), never at construction: the titlebar/resize
 * handle hide-when-inactive toggle, and the brighter active-state stripe.
 * Reproduces the .active-dependent rules the old css/yore-window.css's
 * yore-window[skin="paper"] block used to carry (that file — and the
 * yore-window custom element it styled — was deleted once the wayland
 * compositor's guest windows became WindowSurfaces too; this FRAME_CSS block
 * is now the sole surviving copy of the frame half). The shadow-adopted
 * scrollbar half still lives in js/app-styles.js's embedded window-body
 * sheet's [skin="paper"] :host-context rules. */
/* !important: the titlebar's display:flex comes from .flexRow() at
 * construction (inline), so a plain display:none here would never win. */
.yore-window[skin="paper"]:not(.active) yore-titlebar {
  display: none !important;
}
.yore-window[skin="paper"]:not(.active) yore-resize {
  opacity: 0;
  pointer-events: none;
}
.yore-window[skin="paper"].active yore-resize {
  opacity: 1;
}
.yore-window[skin="paper"] yore-collapse {
  display: none;
}
/* Close glyph recolor (accent, not --c-fg) — the box border/fill are set
 * inline above; the glyph itself is the close control's pseudo-element
 * mask, which CSS must own. Not .active-dependent, but co-located with the
 * rest of the paper block; wins over the base rule by source order (same
 * specificity, no !important needed since neither side is inline). */
.yore-window[skin="paper"] yore-close::after {
  background-color: rgb(var(--c-accent));
}
/* Active titlebar: punch the stripe pattern up from 0.25 to 0.5 so the
 * accent reads as a clearly colored header strip. Both properties are set
 * inline at construction (the default 0.25 stripe + the accent border-
 * bottom), so overriding them for the active+paper case needs !important —
 * same reasoning as the general inactive-titlebar
 * {background: none !important}" rule above. */
.yore-window[skin="paper"].active yore-titlebar {
  background: repeating-linear-gradient(
    0deg,
    transparent 0px, transparent 1px,
    rgb(var(--c-accent) / 0.5) 1px, rgb(var(--c-accent) / 0.5) 2px
  ) !important;
  border-bottom-color: rgb(var(--c-accent) / 0.75) !important;
}
@media (prefers-color-scheme: dark) {
  /* The title pill + close button fills are set inline (light-mode values)
   * at construction; dark mode swaps the color-mix blend target from white
   * to black, so this also needs !important to win over the inline style. */
.yore-window[skin="paper"] yore-title {
    background: color-mix(in srgb, rgb(var(--c-accent)) 28%, black) !important;
    color: color-mix(in srgb, rgb(var(--c-accent)) 60%, white) !important;
  }
  .yore-window[skin="paper"] yore-close {
    background: color-mix(in srgb, rgb(var(--c-accent)) 28%, black) !important;
  }
}
/* Client-side-decorated guest surface (a wayland CSD app — e.g. a GTK
 * headerbar window). The guest draws its OWN frame, rounded corners, and
 * drop shadow inside its buffer (which carries transparent margins), so the
 * host window must contribute no chrome — the background/border/box-shadow
 * would otherwise show through those transparent margins as a white "double
 * frame" around the guest window. The wayland compositor shell tags the
 * mounted window POST-mount (js/linux/wayland-compositor.js adds .wl-csd),
 * and the frame background/border/shadow are committed INLINE at
 * construction, so these need !important to win — same reasoning as the
 * paper-skin .active rules above. (Mirrors css/yore-window.css's
 * yore-window.wl-csd block, which stopped matching when the 3c cutover made
 * guest windows .yore-window divs; CSD windows mount noTitlebar.) */
.yore-window.wl-csd {
  background: transparent !important;
  border-width: 0 !important;
  box-shadow: none !important;
}
/* A CSD host contributes NO titlebar either. Most CSD windows mount
 * noTitlebar (wayland, executor, wine's secondaries) so this is a no-op for
 * them; wine's PRIMARY window is the case that needs it — it mounts WITH pc
 * chrome so a mid-boot reveal (taskbar button, Show Desktop, relaunch) shows
 * a titled window with a boot panel instead of a blank frameless box, and
 * hands the frame over to the guest by tagging .wl-csd at adoption. */
.yore-window.wl-csd yore-titlebar {
  display: none !important;
}
/* Late CSD flip (geometry insets after an SSD mount) must also drop pc's
 * resize grip — it is created at mount when noResize is false. */
.yore-window.wl-csd yore-resize {
  display: none !important;
}
/* The window's bottom edge. The frame border is committed inline with
 * border-bottom-width: 0 (mirroring the classic yore-window), and the bottom
 * line is drawn as a pseudo-element pinned INSIDE yore-body instead — so the
 * body's overflow:hidden clips it away naturally as the collapse animation
 * shrinks the body to 0 height. A real border-bottom would render on the
 * zero-height box too, doubling against the titlebar's border-bottom.
 * (Verbatim from the deleted css/yore-window.css's yore-body::after rule, which
 * the 3c cutover dropped — every window lost its bottom edge.) */
.yore-window > yore-body {
  position: relative;
  overflow: hidden;
}
.yore-window > yore-body::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 1px;
  background: rgb(var(--c-accent) / 0.55);
}
/* CSD guests draw their own frame — no accent rule under the buffer. */
.yore-window.wl-csd > yore-body::after {
  display: none;
}

/* ── Mobile (Windows CE), frame half ────────────────────────────────
   Strip chrome from main app windows: no titlebar, no resize handle, no
   soft border/shadow (windows fill the working area edge-to-edge). Utility
   windows (Properties, Preferences, dialogs) get the SAME mobile chrome
   as regular apps — maximized to the working area, no titlebar/border/
   shadow — but their drag/resize wiring stays live (see the
   "isMobileMode() && !this.opts.utility" guard in wireDrag/wireResize
   below) so they remain repositionable/resizable popovers; they rely on
   in-content buttons (Cancel/OK/Close) for dismissal since they aren't
   tracked by a mobile switcher. Non-lead cluster members (Viz, Playlist,
   Sequencer behind Amp) hide entirely so the mobile experience shows only
   the lead full-screen — their state stays alive in the DOM and is
   reachable from the lead's own UI. Mirrors the deleted css/yore-window.css's
   "html.mobile yore-window" block (js/app-styles.js's embedded window-body
   sheet keeps the app-body half — the .yore-scroll height override +
   touch-target toolbar sizing). */
/* !important: the titlebar's display:flex comes from .flexRow() at
 * construction (inline) — same reasoning as the paper-skin titlebar-hide
 * rule above — so a plain display:none here would never win. Applied to
 * the resize handle too for the same inline-style-precedence safety.
 * Dialogs are excluded IN THE SELECTOR: classic yore-dialog.css re-showed
 * the dialog titlebar (the close X is the primary touch dismissal) by
 * out-specifying a plain hide rule, but specificity can't beat this
 * !important — so the exception moves into the hide itself and the
 * dialog titlebar simply keeps its inline display:flex. */
html.mobile .yore-window:not(.yore-dialog) > yore-titlebar {
  display: none !important;
}
html.mobile .yore-window > yore-resize {
  display: none !important;
}
/* border/box-shadow are committed INLINE at construction (this.border(...)/
 * this.shadow(...) above) — same reasoning as the wl-csd !important block
 * above. */
html.mobile .yore-window {
  border-width: 0 !important;
  box-shadow: none !important;
}
/* The yore-body::after bottom edge (above) is part of the frame chrome, so it
 * goes with the border/shadow on mobile — mirrors the classic
 * "html.mobile yore-window > yore-body::after { display: none }" rule. */
html.mobile .yore-window > yore-body::after {
  display: none;
}
/* Hide non-lead cluster members on mobile so each cluster shows only its
 * lead. Amp is exempt — its onLayout pass stacks all members vertically
 * into the working area, so they need to remain in flow. Excluding amp
 * here (rather than over-overriding with "display: revert") keeps
 * .yore-window.minimized's "display: none" working: a higher-specificity
 * revert beats .minimized, so show-desktop / minimize would silently leave
 * the panels onscreen. */
html.mobile .yore-window[group]:not([group-lead]):not([group="amp"]) {
  display: none !important;
}
/* Visible separator between stacked Amp cluster members on mobile — chrome
 * is hidden so without this each member's bounds blur into the next, and
 * the empty Viz panel reads as "Viz isn't showing up". */
html.mobile .yore-window[group="amp"]:not([group-lead]) {
  border-top: 1px solid rgb(var(--c-accent) / 0.35) !important;
  border-bottom-width: 0;
}
/* ---- Group-clustered windows (classic yore-window.css parity — this block
 * was lost when css/yore-window.css was deleted in #528, leaving
 * data-edge-covered stamped by cluster.js's markEdgeCoverage with no CSS
 * consuming it). Subordinates drop their window buttons — the cluster
 * minimizes/closes as a unit through the lead (an app that wants a panel's
 * × back re-shows it in its own chrome sheet, as Amp does). Docked shared
 * edges collapse to a single line: placeDocked butts the boxes flush and
 * these rules hide the child's facing border wherever the neighbour fully
 * spans it, so adjacent members don't draw a double border. !important
 * because the frame border is committed INLINE at construction (same
 * posture as the mobile border-width overrides above); the mobile amp
 * separator rule above still wins on specificity (0-4-2 vs 0-4-0). The
 * last rule is the pre-first-reflow fallback for a legacy bottom-chain
 * cluster that hasn't been laid out yet. */
.yore-window[group]:not([group-lead]) yore-close,
.yore-window[group]:not([group-lead]) yore-minimize,
.yore-window[group]:not([group-lead]) yore-maximize {
  display: none;
}
.yore-window[data-dock-side="bottom"][data-edge-covered]:not([data-detached]) {
  border-top-width: 0 !important;
}
.yore-window[data-dock-side="top"][data-edge-covered]:not([data-detached]) {
  border-bottom-width: 0 !important;
}
.yore-window[data-dock-side="right"][data-edge-covered]:not([data-detached]) {
  border-left-width: 0 !important;
}
.yore-window[data-dock-side="left"][data-edge-covered]:not([data-detached]) {
  border-right-width: 0 !important;
}
.yore-window[group]:not([group-lead]):not([data-detached]):not([data-dock-side]) {
  border-top-width: 0 !important;
}
/* The body host's own display:flex/flex-direction:column is already set
 * INLINE unconditionally at construction (see the bodyHost setup above) —
 * unlike the classic yore-body, which only flipped to a flex column on
 * mobile. What's genuinely mobile-only is how its CHILDREN size: on mobile
 * the app body must fill the maximized window without depending on
 * applyHeight (which bypasses entirely on mobile — see applyHeight()
 * below — and doesn't know about per-app toolbar classes like
 * .yore-filer-toolbar). yore-toolbar and yore-statusbar keep their natural size;
 * everything else stretches. NOTE: like the settling-transition rule in
 * js/app-styles.js's embedded window-body sheet, the ".yore-window-body >
 * yore-toolbar"/".yore-window-body > yore-statusbar" selectors below are
 * host-anchored and so cannot actually
 * reach into a shadow-rooted app toolbar/statusbar either — yore-toolbar/
 * yore-statusbar are shadow-root content, never a light-DOM direct child of
 * the body host. Preserved verbatim (same dead-rule shape as the classic
 * yore-window.css rule it mirrors) rather than "fixed" here. */
html.mobile .yore-window > .yore-window-body > * {
  flex: 1 1 auto;
  min-height: 0;
}
html.mobile .yore-window > .yore-window-body > yore-toolbar,
html.mobile .yore-window > .yore-window-body > yore-statusbar {
  flex: 0 0 auto;
}

/* Drag-anywhere cursor override: while a drag-anywhere window is being
 * dragged, wireDrag() below adds .yore-window-dragging to <html>. Force the
 * grabbing cursor on every element so the visual cursor stays grabbing
 * regardless of pointer-capture quirks that freeze the captured-element
 * cursor at pointerdown time. Mirrors the identical rule in the deleted
 * css/yore-window.css. */
html.yore-window-dragging,
html.yore-window-dragging * {
  cursor: var(--cursor-grabbing) !important;
}

/* ── Dialog frame chrome (relocated verbatim from the deleted css/yore-dialog.css,
 * epic #420 dialogs PR4) ────────────────────────────────────────────────
 * Dialogs (js/dialog.js's alert/confirm/prompt/custom) and the Run launcher
 * (js/run-dialog.js) are mountWindow windows tagged .yore-dialog / .yore-run-
 * dialog on the light-DOM .yore-window frame — the body content (message,
 * buttons) is built as sdk/gui toolkit widgets with every visual property a
 * fluent call (see js/dialog.js's header), so only the FRAME rules below —
 * chrome selectors no widget call can reach — survive. Sizing: shrink-to-fit
 * (noResize) but clamped so alerts aren't too narrow and long messages don't
 * run edge-to-edge. The file picker widens this via
 * .yore-window.yore-file-picker-dialog in css/yore-file-picker-dialog.css. */
.yore-window.yore-dialog {
  min-width: 280px;
  max-width: 440px;
  max-height: calc(100vh - 32px);
}

/* The titlebar is NOT a drag handle (modals are centered; sheets follow their
 * parent), so drop the grab cursor the window titlebar carries. */
.yore-window.yore-dialog yore-titlebar { cursor: var(--cursor-default); }

/* No roll-up affordance on a dialog — WindowSurface always stamps a
 * yore-collapse button, so suppress it. Close is the only chrome button
 * (minimize/maximize are suppressed at mount via noMinimize/noMaximize). */
.yore-window.yore-dialog yore-collapse { display: none; }

/* Dialogs/sheets and the Run launcher sit OUTSIDE the window activation stack
 * (a modal lives in a fixed toolkit host div; a sheet/Run loses focus only by
 * being dismissed), so they never reliably get the .active class. Without
 * this they render dimmed + destriped and — worst — the generic inactive
 * rule ".yore-window:not(.active) button { pointer-events:none }" (nothing
 * currently declares that generically here, but a future one might) disables
 * their OWN buttons; this was true of the classic yore-window.css equivalent.
 * Force the active presentation. Higher specificity than the inactive rules
 * (no !important) so the fade-in start state is preserved. */
.yore-window.yore-dialog.fade-in.visible:not(.active),
.yore-window.yore-run-dialog.fade-in.visible:not(.active) { opacity: 1; }
.yore-window.yore-dialog:not(.active) :is(button, [role="button"]),
.yore-window.yore-run-dialog:not(.active) :is(button, [role="button"]) { pointer-events: auto; }
.yore-window.yore-dialog:not(.active) yore-titlebar,
.yore-window.yore-run-dialog:not(.active) yore-titlebar {
  background: repeating-linear-gradient(
    0deg, transparent 0px, transparent 1px,
    rgb(var(--c-accent) / 0.25) 1px, rgb(var(--c-accent) / 0.25) 2px
  ) !important;
}
.yore-window.yore-dialog:not(.active) yore-title,
.yore-window.yore-run-dialog:not(.active) yore-title { background: var(--bg-button); }

/* Mobile: dialogs become full-screen windows — phone-sized screens have no
 * room for a centered popover that's smaller than the viewport. The dialog
 * itself spans edge-to-edge with the buttons pinned to the bottom (the
 * button-row metrics are set inline by the toolkit widgets — see
 * js/dialog.js's mobile branch — so only the frame/titlebar/close overrides
 * below, which no widget call can reach, are left here). The classic
 * "html.mobile .yore-dialog.open"/".closing { transform: none }" rules are NOT
 * carried forward: .open/.closing are stamped only on
 * .yore-modal-host/.yore-dialog-sheet-dim by js/window-manager/dialog-host.js,
 * never on the .yore-dialog window itself, so that class combination never
 * occurs — dead even in the classic sheet — and the base rule below already
 * sets transform: none unconditionally. */
html.mobile .yore-dialog {
  position: fixed;
  inset: 0;
  margin: 0;
  width: auto;
  max-width: none;
  height: auto;
  max-height: none;
  display: flex;
  flex-direction: column;
  border-width: 0;
  box-shadow: none;
  transform: none;
}
/* !important: the titlebar's height/padding are set INLINE at construction
 * (this.h()/this.padX() in the titlebar-building branch above), so plain
 * declarations silently lose here — same reasoning as the paper-skin and
 * general mobile !important rules above. */
html.mobile .yore-dialog yore-titlebar {
  height: 44px !important;
  padding: 0 8px !important;
  flex: 0 0 auto;
}
html.mobile .yore-dialog yore-title {
  font-size: 16px;
  height: auto !important;
  line-height: 1.2 !important;
  padding: 4px 12px !important;
}
/* Touch-first: the X is the primary dismissal (no Esc / backdrop), so
 * enlarge the shared close button to a 36px tap target and force the glyph
 * visible (no hover on touch). */
html.mobile .yore-dialog yore-close {
  width: 36px !important;
  height: 36px !important;
  left: 6px !important;
  border-color: rgb(var(--c-accent) / 0.35);
}
html.mobile .yore-dialog yore-close::after {
  inset: 9px;
  opacity: 1;
}
`;

export interface WindowSurfaceOptions {
  /** Unique window identity — mirrors yore-window's `name` attribute. */
  name: string;
  /** Titlebar + taskbar label. Falls back to `name`. */
  label?: string;
  labelSuffix?: string;
  group?: string;
  groupLead?: boolean;
  minId?: string;
  /** Cluster-docking attributes, plumbed through as data-* only — no
   *  docking/reflow logic runs in 3a (see the header comment). */
  dockTo?: string;
  dockSide?: "top" | "bottom" | "left" | "right";
  dockAlign?: "start" | "center" | "end";
  /** Pin a left/right-docked panel's bottom to the adjacent column
   *  (`dock-fit-height` — Amp's Playlist tracks Amp+Viz). Presence is what
   *  cluster.ts reads; `"column"` is the only shipped value. */
  dockFitHeight?: boolean | string;
  /** Inherit the dock parent's width on a top/bottom start-align. False
   *  writes `dock-fit-width="false"` so a child keeps its own width
   *  (Amp's Sequencer). */
  dockFitWidth?: boolean;

  noResize?: boolean;
  /** Vertical-only resize (yore-window's `resize-y`). */
  resizeY?: boolean;
  noClose?: boolean;
  noMinimize?: boolean;
  noMaximize?: boolean;
  noTitlebar?: boolean;
  dragAnywhere?: boolean;
  noActivate?: boolean;
  noTaskButton?: boolean;
  utility?: boolean;
  /** Compact titlebar metrics (14px bar, 8px buttons, 11px title) WITHOUT
   *  utility's behavioral semantics (mobile drag/resize allowance, the
   *  `utility` attribute). For grouped panel clusters like Amp whose classic
   *  chrome CSS shrank the titlebar via stylesheet overrides — those rules
   *  can't beat the inline metrics resolved at construction below, so the
   *  compactness must be requested here instead. */
  compact?: boolean;
  sticky?: boolean;
  alwaysOnTop?: boolean;

  /** Pixel floor, or `"content"` to measure the body's min-content size
   *  (yore-window's `min-width`/`min-height` sentinel). */
  minWidth?: number | "content";
  minHeight?: number | "content";
  /** "W/H" — resize keeps the body locked to this aspect (width drives). */
  aspectBody?: string;

  document?: boolean;
  documentIcon?: string;
  skin?: string;

  /** Mobile (Windows CE) chrome mode — a PROGRAM preference, injected at
   *  construction (js/mobile.ts's `isMobile()`, evaluated once at boot; the
   *  mode never flips live). Drives the body host's `mobile` attribute, the
   *  drag/resize lockout for non-utility windows, and the `applyHeight`
   *  bypass. The frame never reads the `html.mobile` class itself. */
  mobile?: boolean;

  minimized?: boolean;
  width?: number;
  height?: number;
  left?: number;
  top?: number;

  /** Adopted into the body's shadow root. Mirrors yore-window's `_appSheets`
   *  instance field — also settable directly (`surface._appSheets =
   *  sheets`) for exact timing parity with app-mount.js's
   *  `win._appSheets = sheets` (set on the instance BEFORE the DOM
   *  insertion that triggers the real shadow attach — see
   *  `mountToContent`). */
  appSheets?: CSSStyleSheet[];
}

export interface WindowMountIdentity {
  app: string;
  classNames?: string;
  instanceKey?: string | number | null;
  trayId?: string;
  startClosed?: boolean;
  userClosed?: boolean;
  onClose?: (win?: unknown) => unknown;
}

/** A titlebar/window-control square button — the `yore-close`/`yore-minimize`/
 *  `yore-maximize`/`yore-collapse` glyph squares, reproduced as one shared shape
 *  (border + bg-button face, a `::after` glyph that fades in on hover). The
 *  glyph mask auto-scales to the box (center/contain), so utility mode just
 *  shrinks the box — no separate small-glyph CSS variant needed (a minor,
 *  deliberate simplification vs. yore-window.css's separate 7px `::before`/
 *  `::after` width override for utility windows). */
const BUTTON_TAG: Record<"close" | "min" | "max" | "collapse", string> = {
  close: "yore-close",
  min: "yore-minimize",
  max: "yore-maximize",
  collapse: "yore-collapse",
};

class WinButton extends Widget {
  constructor(kind: "close" | "min" | "max" | "collapse", size: number) {
    super(BUTTON_TAG[kind]);
    this.w(size).h(size);
    this.border("rgb(var(--c-fg) / 0.7)");
    this.bg("var(--bg-button)");
    this.color("rgb(var(--c-fg) / 0.7)");
    this.disposers.push(adoptWhenRooted(this.node, FRAME_CSS));
  }
}

class WindowTitleBar extends Widget {
  constructor() {
    super("yore-titlebar");
  }

  onCollapseDoubleClick(fn: () => void): this {
    return this.own(
      listenDelegated(this.node, "dblclick", (target) => {
        if (
          !target.closest(
            ":is(yore-close, yore-minimize, yore-maximize, yore-collapse), [data-document-title]",
          )
        )
          fn();
      }),
    );
  }
}

class WindowTitleLabel extends Widget {
  private readonly suffix: TitleSpan | null;

  constructor(label: string, suffixText?: string) {
    super("yore-title-label");
    this.text(label);
    if (suffixText) {
      this.suffix = new TitleSpan(suffixText);
      this.child(this.suffix);
    } else {
      this.suffix = null;
    }
  }

  setLabel(label: string): void {
    setLeadingText(this.node, label);
  }

  beginEdit(opts: TitleEditOpts): Dispose {
    const priorText = leadingText(this.node);
    setLeadingText(this.node, opts.initial);
    this.node.setAttribute("contenteditable", "plaintext-only");
    selectLeadingText(this.node);
    this.node.focus();

    let done = false;
    let offKey: Dispose = () => {};
    let offBlur: Dispose = () => {};
    const teardown = () => {
      this.node.removeAttribute("contenteditable");
      if (this.suffix) this.child(this.suffix);
      offKey();
      offBlur();
    };
    const cancel = () => {
      if (done) return;
      done = true;
      teardown();
      setLeadingText(this.node, priorText);
      opts.onCancel();
    };
    const commit = () => {
      if (done) return;
      done = true;
      const next = leadingText(this.node).trim();
      teardown();
      opts.onCommit(next);
    };
    offKey = listen(this.node, "keydown", (event) => {
      const key = (event as KeyboardEvent).key;
      if (key === "Enter") {
        event.preventDefault();
        commit();
      } else if (key === "Escape") {
        event.preventDefault();
        cancel();
      }
    });
    offBlur = listen(this.node, "blur", () => {
      if (leadingText(this.node).trim() === opts.initial) cancel();
      else commit();
    });
    return cancel;
  }
}

class WindowTitle extends Widget {
  constructor() {
    super("yore-title");
  }

  documentTitle(): this {
    this.node.setAttribute("data-document-title", "");
    return this;
  }
}

class WindowTitleIcon extends Icon {
  constructor(name: string) {
    super(name.replace(/^px-/, ""));
  }
}

class WindowTitleChevron extends TitleSpan {
  constructor() {
    super("▾");
  }
}

class WindowResizeHandle extends Widget {
  constructor() {
    super("yore-resize");
  }
}

/** A plain-element reproduction of `<yore-window>` (js/components/yore-window.js)
 *  — the frame + titlebar + resize + drag/resize/collapse/activate behaviors,
 *  as a toolkit widget. See the file header for the full parity/deviation
 *  ledger; the short version (updated for Phase 3c, the mountWindow cutover):
 *   - API parity: `setKeyHandler`, `$root`, `setTitle`, `setBodySize`,
 *     `applyHeight`, `activate`, `toggleCollapse` match yore-window's names
 *     and semantics. `js/app-mount.js`'s `doMountWindow` installs thin
 *     forwarding wrappers for all of these directly on `surface.el`
 *     (`el.setTitle = (l) => surface.setTitle(l)`, etc., plus a `$root`
 *     getter) — see that file's `bindWindowElementApi` — so the DOM node
 *     handed back to app code (`mountWindow`'s return value) behaves exactly
 *     like the old `<yore-window>` custom element for every call site that
 *     does `win.setKeyHandler(...)` / `win.$root` / … without holding a
 *     `WindowSurface` reference at all.
 *   - Instance-state seams: `_contentRoot`, `_appSheets` stay fields on the
 *     `WindowSurface` instance (app-mount.js sets `surface._appSheets`
 *     directly — it holds the surface, not just the element). `_keyHandler`
 *     lives as a plain expando on `this.el` instead (not a class field) —
 *     `js/window-manager/index.js`'s `syncActiveAppHandler` reads
 *     `lead._keyHandler` off the raw DOM element it found via
 *     `querySelectorAll(WINDOW_SEL)`, so the handler has to be reachable
 *     from the element itself, not hidden behind the wrapper class.
 *     `_instance` is NOT specially handled here at all — apps read/write
 *     `win._instance` as a plain expando on the returned element (Page/
 *     Sheet/Text/Slide's `mountedWin._instance = entry` pattern), which
 *     works unmodified since HTMLElements accept arbitrary properties.
 *   - Cluster docking (reflow/placeDocked/findDockTarget) is NOT here, and
 *     since #874 W2 neither is the drag-time subtree CARRY: the frame emits
 *     `onDragStart`/`onDragMove`/`onDragEnd` value events and
 *     js/window-manager/cluster.ts's `bindClusterDrag` (bound by app-mount
 *     for grouped windows) moves the docked siblings. A WindowSurface never
 *     repositions a sibling.
 *   - Cross-window activation arbitration is BOUND, not imported:
 *     `activate()` emits `onActivateIntent`, which js/window-manager's
 *     `bindWindowFrame` maps to the real `bringToFront(el)` at mount — so a
 *     mounted WindowSurface dims every other active window, fans out to its
 *     group, and syncs the key-handler stack exactly like before.
 *   - Document-window title chrome (file-icon / label / suffix / rename
 *     chevron / click target) IS built, with the SAME light-DOM shape
 *     yore-window.js stamps: `yore-titlebar > yore-title >
 *     yore-title-label`, optionally with icon and chevron children.
 *     `js/document-window.js`'s `installDocumentRename` and
 *     `js/app-mount.js`'s document-menu click wiring both query this shape
 *     UNCHANGED. The titlebar/close/minimize/maximize/collapse/resize
 *     elements are also given their classic TAG names (`yore-titlebar`,
 *     `yore-close`, `yore-minimize`, `yore-maximize`, `yore-collapse`, `yore-resize`,
 *     `yore-body` for the body host) alongside their `yorew-*`/`yore-window-*`
 *     semantic data markers — free of charge for any global (non-shadow) stylesheet
 *     keyed on those descendant tags (this file's own dialog-frame FRAME_CSS
 *     rules — see below — and `css/yore-file-picker-dialog.css`'s `yore-body`
 *     rule) once its ROOT
 *     selector is updated to the tag-agnostic union (see that file's Phase 3c
 *     edit) — only the OUTER `yore-window` root token needed fixing, every
 *     descendant-tag selector kept matching for free.
 *   - The elastic sub-cell drag/resize feel is reproduced via
 *     `drag-math.ts`'s `snapWithElastic` (through `Widget.draggable`'s
 *     `snap` option), applied directly to the eased position/size.
 *     yore-window instead keeps the DOM at the pure snapped value and layers
 *     a separate `transform: translate()` for the sub-cell wobble, reset
 *     with a `.settling` transition on drop. Same motion curve, simpler
 *     DOM — see `wireDrag`/`wireResize`.
 */
class WindowBodyContent extends Widget {
  constructor() {
    super("div");
    this.set("display", "contents");
  }

  appendNative(node: unknown): void {
    this.node.appendChild(node as Node);
  }

  mountIn(root: ShadowRoot): void {
    root.appendChild(this.node);
  }
}

export class WindowSurface extends Box {
  readonly name: string;
  _appSheets: CSSStyleSheet[] | null;
  _contentRoot: ShadowRoot | null = null;
  _instance: unknown = null;

  private opts: WindowSurfaceOptions;
  private titlebarEl: Widget | null = null;
  private bodyHost: HTMLElement;
  private titleLabelSpan: WindowTitleLabel | null = null;
  private mounted = false;
  private readonly bodyContent = new WindowBodyContent();
  private collapseHandler: (() => void) | null = null;

  // ── Intent + gesture value events (Decision 2) — see the file header ──
  private closeIntentE = new FrameEvent<void>();
  private minimizeIntentE = new FrameEvent<void>();
  private maximizeIntentE = new FrameEvent<void>();
  private collapseIntentE = new FrameEvent<void>();
  private snapMenuIntentE = new FrameEvent<FrameRect>();
  private activateIntentE = new FrameEvent<void>();
  private keyHandlerChangedE = new FrameEvent<void>();
  private dragStartE = new FrameEvent<DragStartInfo>();
  private dragMoveE = new FrameEvent<DragMoveInfo>();
  private dragEndE = new FrameEvent<GestureEndInfo>();
  private resizeStartE = new FrameEvent<void>();
  private resizeMoveE = new FrameEvent<GestureEndInfo>();
  private resizeEndE = new FrameEvent<GestureEndInfo>();

  // ── Injected gesture policy (Decision 5) — null until a binder installs ──
  private dragClamp: ((left: number, top: number) => { left: number; top: number }) | null = null;
  private snapToGrid: (() => boolean) | null = null;

  constructor(opts: WindowSurfaceOptions) {
    super();
    this.own(() => this.bodyContent.dispose());
    this.opts = opts;
    this.name = opts.name;
    this._appSheets = opts.appSheets ?? null;

    this.node.classList.add("yore-window");
    this.node.classList.add("fade-in");
    this.node.classList.add("grid-highlight");
    this.disposers.push(adoptWhenRooted(this.node, FRAME_CSS));
    this.node.dataset.name = opts.name;
    if (opts.group) this.node.dataset.group = opts.group;
    if (opts.groupLead) this.node.dataset.groupLead = "1";
    if (opts.dockTo) this.node.dataset.dockTo = opts.dockTo;
    if (opts.dockSide) this.node.dataset.dockSide = opts.dockSide;
    if (opts.dockAlign) this.node.dataset.dockAlign = opts.dockAlign;
    if (opts.dockFitHeight)
      this.node.setAttribute(
        "dock-fit-height",
        opts.dockFitHeight === true ? "column" : opts.dockFitHeight,
      );
    if (opts.dockFitWidth === false) this.node.setAttribute("dock-fit-width", "false");
    if (opts.minId) this.node.dataset.minId = opts.minId;
    if (opts.utility) this.node.dataset.utility = "1";
    if (opts.document) this.node.dataset.document = "1";
    if (opts.resizeY) this.node.dataset.resizeY = "1";

    // ── Bare (non-`data-`) attributes ──
    // yore-window.js's window-manager/window-actions/cluster-dock queries read
    // these as PLAIN attributes (`[group="x"]`, `hasAttribute("sticky")`, …),
    // not `data-*`. Phase 3b generalized those queries to a shared
    // `.yore-window` selector (js/window-manager/window-el.js),
    // so a WindowSurface has to carry the same bare attributes a `<yore-window>`
    // would for that union selector to keep matching identically once a
    // WindowSurface is actually constructed (Phase 3c) — this is pure
    // future-proofing today; nothing constructs one yet. Kept ALONGSIDE the
    // `data-*` mirror above (some callers, e.g. this class's own drag/dock
    // wiring, read the dataset form) rather than replacing it.
    this.node.setAttribute("name", opts.name);
    if (opts.group) this.node.setAttribute("group", opts.group);
    if (opts.groupLead) this.node.setAttribute("group-lead", "");
    if (opts.minId) this.node.setAttribute("min-id", opts.minId);
    if (opts.utility) this.node.setAttribute("utility", "");
    // `skin` is a REAL (bare) attribute, not `data-skin` — js/app-styles.js's
    // embedded window-body sheet's paper-skin scrollbar rules and this
    // file's own paper-skin FRAME_CSS
    // both key on `[skin="paper"]` (matching the classic `skin` attribute
    // the old yore-window.js custom element also used), and Stickies'
    // `applyColor` (stickies-window.ts) re-asserts
    // it post-mount the same way. Set here at CONSTRUCTION time (not just
    // post-mount) because the titlebar's compact/paper metrics below are
    // resolved ONCE, inline, when the titlebar is built — a post-mount
    // `setAttribute` can flip CSS-only rules but can never retroactively
    // change an inline height/padding/color already committed to the DOM.
    if (opts.skin) this.node.setAttribute("skin", opts.skin);
    if (opts.document) this.node.setAttribute("document", "");
    if (opts.resizeY) this.node.setAttribute("resize-y", "");
    if (opts.sticky) this.node.setAttribute("sticky", "");
    if (opts.alwaysOnTop) this.node.setAttribute("always-on-top", "");
    if (opts.noResize) this.node.setAttribute("no-resize", "");
    if (opts.noClose) this.node.setAttribute("no-close", "");
    if (opts.noMinimize) this.node.setAttribute("no-minimize", "");
    if (opts.noMaximize) this.node.setAttribute("no-maximize", "");
    if (opts.noTitlebar) this.node.setAttribute("no-titlebar", "");
    if (opts.noActivate) this.node.setAttribute("no-activate", "");
    if (opts.noTaskButton) this.node.setAttribute("no-task-button", "");
    if (opts.dragAnywhere) this.node.setAttribute("drag-anywhere", "");
    this.node.setAttribute("label", opts.label ?? opts.name);

    this.absolute();
    this.flexCol();
    this.boxBorder();
    this.clip();
    // Frame border as LONGHANDS, not the `border` shorthand. Chrome serializes
    // `border: 1px solid rgb(var(--c-accent) / α)` as empty longhands in the
    // style attribute; any getAttribute("style") → mutate → setAttribute
    // roundtrip (html-canvas capture used to do this on every genie
    // minimize/maximize) then wipes the border to computed 0px. Per-side
    // longhands with the same var() color serialize and roundtrip cleanly —
    // defense in depth alongside captureElement's property-level restore.
    // Bottom stays 0: the bottom edge is drawn by yore-body::after (see
    // FRAME_CSS) so collapse can clip it away with the body height.
    const frameBorder = "1px solid rgb(var(--c-accent) / 0.55)";
    this.setInline("border-top", frameBorder);
    this.setInline("border-right", frameBorder);
    this.setInline("border-left", frameBorder);
    this.setInline("border-bottom-width", "0");
    this.bg("var(--bg-window)");
    this.shadow("2px 2px 0 rgb(var(--c-accent) / 0.2)");

    // No hardcoded width fallback: leave the box unsized (shrink-to-fit,
    // like a real yore-window with no inline width) when the caller doesn't
    // pass one. app-mount.js's DEFAULT_WIDTH/DEFAULT_HEIGHT fallback (with
    // its author-facing console.warn) is the ONE authoritative "caller
    // forgot to size this window" decision — a WindowSurface-level default
    // would silently mask that warning AND force noResize shrink-to-fit
    // dialogs (alert/confirm/prompt, sign-on, …) to a fixed pixel width
    // instead of hugging their content.
    if (opts.width != null) this.w(opts.width);
    if (opts.height != null) this.h(opts.height);
    // Same "no hardcoded fallback" rule as width/height above: leave
    // left/top UNSET (empty string, falsy) when the caller doesn't pass
    // one, rather than defaulting to 0. app-mount.js's cascade/center
    // placement fallback (`doMountWindow`) gates on `!win.style.left &&
    // !win.style.top` being true (empty string) to decide "this window
    // needs a seed position" — defaulting to "0px" here would make that
    // check permanently false, so EVERY window would silently stack at
    // the top-left corner instead of cascading.
    if (opts.left != null) this.left(opts.left);
    if (opts.top != null) this.top(opts.top);
    // The band BASE z only — the real monotonic slot within the band comes
    // from the z counters, which are policy: js/window-manager's
    // `bindWindowFrame` assigns it (via `.z()`) at mount, synchronously in
    // the same task, before anything paints.
    const band: ZBand = opts.sticky ? "sticky" : opts.alwaysOnTop ? "alwaysOnTop" : "windowBase";
    this.z(Z_BANDS[band]);

    if (opts.minimized) this.node.classList.add("minimized");

    // ── Titlebar ──
    const wantTitlebar = !opts.noTitlebar;
    // Paper skin (Stickies) wears the SAME compact 14px/11px titlebar form
    // as a utility window, so it rides `compact` below for every metric
    // utility already drove — only its justify-content (flex-start, not
    // centered) and its per-widget accent coloring (close button, title
    // pill) are genuinely paper-specific. These are resolved HERE, inline,
    // at construction — not left to CSS — because inline style always wins
    // over a stylesheet rule of any specificity; a paper-window descendant
    // titlebar rule could never override an
    // already-applied `.h(20)`. Only the genuinely RUNTIME-state-dependent
    // paper rules (things that toggle with `.active`, which isn't known at
    // construction time) live in FRAME_CSS below.
    const isPaper = opts.skin === "paper";
    const compact = opts.utility || isPaper || !!opts.compact;
    if (wantTitlebar) {
      const tb = new WindowTitleBar()
        .flexRow()
        .justify(isPaper ? "start" : "center")
        .relative()
        .h(compact ? 14 : 20)
        .padX(isPaper ? 4 : 6)
        .borderBottom("rgb(var(--c-accent) / 0.55)")
        .bg(
          "repeating-linear-gradient(0deg, transparent 0px, transparent 1px, rgb(var(--c-accent) / 0.25) 1px, rgb(var(--c-accent) / 0.25) 2px)",
        );
      this.titlebarEl = tb;

      const btnSize = compact ? 8 : 11;
      const barH = compact ? 14 : 20;
      const btnTop = (barH - btnSize) / 2;
      const gap = compact ? 10 : 14;
      const leftStart = compact ? 4 : 6;

      const leftBtns: WinButton[] = [];
      if (!opts.noClose) {
        const b = new WinButton("close", btnSize);
        // Paper's close button is accent-tinted (border + fill both derive
        // from the host's inline `--c-accent`, set per-window by Stickies'
        // colors.ts) instead of the system --bg-button/fg face — reproduces
        // `yore-window[skin="paper"] yore-close` verbatim. The glyph itself
        // (the close control's `::after` mask color) stays CSS since it's a
        // pseudo-element (see the paper block in FRAME_CSS).
        if (isPaper) {
          b.border("rgb(var(--c-accent) / 0.75)");
          b.bg("color-mix(in srgb, rgb(var(--c-accent)) 18%, white)");
        }
        // Intent, not action: the bound policy (js/window-actions.ts's
        // `bindWindowFrameActions`) owns the dirty-check + before-close emit
        // + `_closeAction` override; the frame only reports the press.
        b.onClick(() => this.closeIntentE.emit());
        leftBtns.push(b);
      }
      if (!opts.noMinimize) {
        const b = new WinButton("min", btnSize);
        b.onClick(() => this.minimizeIntentE.emit());
        leftBtns.push(b);
      }
      if (!opts.noMaximize) {
        const b = new WinButton("max", btnSize);
        b.onClick(() => this.maximizeIntentE.emit());
        // Right-click → the split-screen tiling menu. The frame reports the
        // button's anchor box; the bound policy builds and opens the menu.
        b.onRightClick((event) => {
          event.consume();
          const r = b.rect();
          this.snapMenuIntentE.emit({ left: r.left, top: r.top, width: r.width, height: r.height });
        });
        leftBtns.push(b);
      }
      leftBtns.forEach((b, i) => {
        b.absolute()
          .top(btnTop)
          .left(leftStart + i * gap);
        tb.child(b);
      });

      const titleSpan = new WindowTitle()
        .font("'VT323', monospace")
        .size(compact ? 11 : 16)
        .letterSpacing(0.05)
        .padX(isPaper ? 6 : 10)
        .h(compact ? 12 : 18)
        .lineHeight(compact ? "12px" : "18px")
        .color(isPaper ? "rgb(var(--c-accent))" : "rgb(var(--c-fg) / 0.75)")
        .bg(isPaper ? "color-mix(in srgb, rgb(var(--c-accent)) 22%, white)" : "var(--bg-button)")
        .maxW(isPaper ? "calc(100% - 32px)" : "calc(100% - 100px)")
        .ellipsis();
      // Paper's title pill is absolutely centered (a left-anchored yore-close
      // would otherwise shove it off-center in the flex-start titlebar) and
      // non-interactive — reproduces the paper title treatment
      // verbatim.
      if (isPaper) {
        titleSpan.absolute().left("50%").noPointer();
        titleSpan.translate("-50%");
      }
      if (!opts.document) titleSpan.upper();
      // Document-window chrome: file glyph + label + down chevron, with the
      // title itself acting as a click target (wired in app-mount, exactly
      // as it was for a real yore-window). `data-document-title` opts the
      // title span OUT of the titlebar's dblclick-to-collapse handler below
      // (a double-click there means "rename", per document-window.js's
      // installDocumentRename) — same marker yore-window.js stamps.
      if (opts.document) {
        titleSpan.documentTitle();
        if (opts.documentIcon) {
          titleSpan.child(new WindowTitleIcon(opts.documentIcon));
        }
      }
      const labelText = new WindowTitleLabel(opts.label ?? opts.name, opts.labelSuffix);
      this.titleLabelSpan = labelText;
      titleSpan.child(labelText);
      if (opts.document) {
        titleSpan.child(new WindowTitleChevron());
      }
      tb.child(titleSpan);

      const collapseBtn = new WinButton("collapse", btnSize);
      collapseBtn
        .absolute()
        .top(btnTop)
        .right(opts.utility ? 4 : 6);
      collapseBtn.onClick(() => this.collapseIntentE.emit());
      tb.child(collapseBtn);

      this.child(tb);

      // Titlebar double-click = the collapse intent too (window-shading).
      // Delegated so the composed path resolves correctly; presses on the
      // chrome buttons / a document title pill (rename target) don't count.
      tb.onCollapseDoubleClick(() => this.collapseIntentE.emit());
    }

    // ── Body ── a plain host element; the shadow root attaches lazily in
    // `mountToContent()` (see that method's comment for why). Tagged
    // `yore-body` (like yore-window.js's real body host) so a global stylesheet
    // keyed on that descendant tag (css/yore-file-picker-dialog.css's
    // `yore-body { min-width/min-height }` rule) keeps matching once its root
    // selector is updated to the tag-agnostic union.
    this.bodyHost = document.createElement("yore-body");
    this.bodyHost.classList.add("yore-window-body");
    this.bodyHost.style.setProperty("flex", "1 1 auto");
    this.bodyHost.style.setProperty("min-height", "0");
    this.bodyHost.style.setProperty("display", "flex");
    this.bodyHost.style.setProperty("flex-direction", "column");
    // `html.mobile` selectors can't cross the shadow boundary (the shadow
    // root attaches lazily in mountToContent below), so mirror the mobile
    // flag onto the body host itself, like yore-window.js's real body host
    // did. App shadow sheets target mobile overrides with
    // `:host([mobile]) …`.
    if (opts.mobile) this.bodyHost.setAttribute("mobile", "");
    this.node.append(this.bodyHost);

    // ── Resize handle ──
    if (!opts.noResize) {
      const r = new WindowResizeHandle()
        .absolute()
        .bottom(0)
        .right(0)
        .w(10)
        .h(10)
        .cursor(opts.resizeY ? "ns-resize" : "nwse-resize")
        .z(10);
      this.child(r);
      this.wireResize(r);
    }

    if (!opts.noActivate) this.wireActivation();
    this.wireDrag();

    this.bindElementApi();
    // Register the titlebar-label edit capability with the platform handle
    // (Decision 1's `beginTitleEdit` — the handle owns the contract, this
    // frame owns the label DOM). W6 converts `installDocumentRename` onto it.
    windowHandle(this.node)._setTitleEditProvider((o) => this.beginTitleEdit(o));
  }

  frameHandle(): WindowHandle {
    return windowHandle(this.node);
  }

  configureMount(identity: WindowMountIdentity): void {
    this.node.setAttribute("app", identity.app);
    if (identity.classNames) {
      for (const className of identity.classNames.split(/\s+/)) {
        if (className) this.node.classList.add(className);
      }
    }
    if (identity.instanceKey != null) this.node.dataset.instanceKey = String(identity.instanceKey);
    if (identity.trayId) this.node.dataset.trayId = identity.trayId;
    if (identity.startClosed) this.node.dataset.closed = "1";
    if (identity.userClosed) this.node.dataset.userClosed = "1";
    if (identity.onClose) this.frameHandle().setCloseAction(identity.onClose);
  }

  revealMounted(sheetOwnsAppear: boolean): void {
    if (!sheetOwnsAppear || this.node.classList.contains("fade-in")) void this.node.offsetWidth;
    this.node.classList.add("visible");
  }

  // ── Intent + gesture events / injected policy (the W2 seam) ───────────
  // The frame REPORTS; the bound policy DECIDES. js/app-mount.ts binds these
  // at mount (see the file header for who binds what).
  onCloseIntent(fn: () => void): Dispose {
    return this.closeIntentE.listen(fn);
  }
  onMinimizeIntent(fn: () => void): Dispose {
    return this.minimizeIntentE.listen(fn);
  }
  onMaximizeIntent(fn: () => void): Dispose {
    return this.maximizeIntentE.listen(fn);
  }
  onCollapseIntent(fn: () => void): Dispose {
    return this.collapseIntentE.listen(fn);
  }
  /** Right-click on the maximize button — `anchor` is the button's viewport
   *  box; the policy opens the tiling menu below it. */
  onSnapMenuIntent(fn: (anchor: FrameRect) => void): Dispose {
    return this.snapMenuIntentE.listen(fn);
  }
  /** Pointerdown anywhere in the frame (and every explicit `activate()`
   *  call) — the policy raises/dims/fans-out via the real `bringToFront`. */
  onActivateIntent(fn: () => void): Dispose {
    return this.activateIntentE.listen(fn);
  }
  /** The `_keyHandler` expando changed — the WM re-syncs its broker stack if
   *  this window is active. A W2-transitional seam: W6 replaces the expando
   *  with `handle.onKey` and retires this event with it. */
  onKeyHandlerChanged(fn: () => void): Dispose {
    return this.keyHandlerChangedE.listen(fn);
  }
  onDragStart(fn: (g: DragStartInfo) => void): Dispose {
    return this.dragStartE.listen(fn);
  }
  onDragMove(fn: (g: DragMoveInfo) => void): Dispose {
    return this.dragMoveE.listen(fn);
  }
  onDragEnd(fn: (g: GestureEndInfo) => void): Dispose {
    return this.dragEndE.listen(fn);
  }
  /** POINTER-gesture events — they fire only while the user drags the
   *  resize handle. For "the window changed size, from any cause" observe
   *  size, not gestures. */
  onResizeStart(fn: () => void): Dispose {
    return this.resizeStartE.listen(fn);
  }
  onResizeMove(fn: (g: GestureEndInfo) => void): Dispose {
    return this.resizeMoveE.listen(fn);
  }
  onResizeEnd(fn: (g: GestureEndInfo) => void): Dispose {
    return this.resizeEndE.listen(fn);
  }
  /** Inject the drag-time position clamp (the WM's working-area/strut-aware
   *  `clampToViewport`). Without one, drags are unclamped. */
  setDragClamp(fn: (left: number, top: number) => { left: number; top: number }): void {
    this.dragClamp = fn;
  }
  /** Inject the live snap-to-grid preference (Appearance → Snap windows to
   *  grid). Re-read per gesture step; without one, gestures never snap. */
  setSnapToGrid(fn: () => boolean): void {
    this.snapToGrid = fn;
  }

  // ── mountWindow return-value parity ──────────────────────────────────
  // `js/app-mount.js`'s `doMountWindow` returns `this.el` (not the
  // `WindowSurface` wrapper) so every existing call site that holds the
  // object `mountWindow()` resolves to — 50+ across js/apps/** — keeps
  // calling `win.setKeyHandler(...)` / `win.$root` / `win.setTitle(...)` /
  // `win.setBodySize(...)` / `win.applyHeight(...)` / `win.toggleCollapse()`
  // exactly like it did against a real `<yore-window>` custom element, with
  // no awareness a `WindowSurface` wrapper exists underneath. This installs
  // thin forwarders once, at construction. `activate()` isn't forwarded as
  // a method most apps call (yore-window exposed it mainly for yore-close/yore-
  // collapse's delegator, which WindowSurface doesn't use) but IS forwarded
  // for the rare direct caller (js/window-manager `activateWindow` back-
  // compat alias, dock.js).
  private bindElementApi(): void {
    const el = this.node as WindowElement & Record<string, unknown>;
    el.setKeyHandler = (fn: (e: KeyboardEvent) => boolean | void) => this.setKeyHandler(fn);
    el.setTitle = (label: string | null | undefined) => this.setTitle(label);
    el.setBodySize = (w: number, h: number) => this.setBodySize(w, h);
    el.applyHeight = (h: number) => this.applyHeight(h);
    el.activate = () => this.activate();
    el.toggleCollapse = () => this.toggleCollapse();
    Object.defineProperty(el, "$root", {
      configurable: true,
      get: () => this.$root,
    });
  }

  // Reach the element's inline style directly for the handful of CSS
  // properties that have no public fluent Widget method (border-bottom-
  // width alone, as opposed to the full border shorthand). Only ever
  // called on `this` — never on a sibling/child widget, which would need
  // Widget's own (inaccessible-from-here) protected `set()`.
  private setInline(prop: string, value: string): void {
    this.node.style.setProperty(prop, value);
  }

  // ── Frame geometry (hosts-aware) ─────────────────────────────────────
  // Permanent html-in-canvas hosts own left/top/width/height/z-index on the
  // host canvas, not the `.yore-window` child. Route every frame write through
  // the platform window handle's `setFrame` so drag/resize/z-order keep
  // working whether or not hosts are installed — no CSSOM patching.
  override left(v: number | string): this {
    windowHandle(this.node).setFrame({ left: v });
    return this;
  }
  override top(v: number | string): this {
    windowHandle(this.node).setFrame({ top: v });
    return this;
  }
  override w(v: number | string): this {
    windowHandle(this.node).setFrame({ width: v });
    return this;
  }
  override h(v: number | string): this {
    windowHandle(this.node).setFrame({ height: v });
    return this;
  }
  override z(n: number): this {
    windowHandle(this.node).setFrame({ zIndex: n });
    return this;
  }

  // ── Public API (yore-window parity) ──────────────────────────────────

  /** Same contract as CbWindow.setKeyHandler: the caller declares its
   *  handler once, stored as a plain expando on `this.el` (NOT a class
   *  field — `js/window-manager/index.js`'s `syncActiveAppHandler` reads
   *  `lead._keyHandler` off the raw DOM element it found via
   *  `querySelectorAll(WINDOW_SEL)`, so the handler must be reachable from
   *  the element itself). Emits `onKeyHandlerChanged` so the bound WM can
   *  refresh its broker stack if this window is already active — same net
   *  effect as CbWindow's `syncWindowKeyHandler(this)` call. */
  setKeyHandler(fn: ((e: KeyboardEvent) => boolean | void) | null): void {
    (this.node as WindowElement)._keyHandler = fn;
    this.keyHandlerChangedE.emit();
  }

  /** The shadow root on the body host. Falls back to the window's own
   *  element before mount, exactly like CbWindow.$root falls back to
   *  `this` before connect. */
  get $root(): ShadowRoot | HTMLElement {
    return this._contentRoot ?? this.node;
  }

  /** Retitle a live window — mirrors CbWindow.setTitle (updates the
   *  rendered label; the suffix span is untouched, matching the original's
   *  "preserves any title suffix"). */
  setTitle(label: string | null | undefined): void {
    const text = label == null ? "" : String(label);
    this.node.setAttribute("label", text);
    if (!this.titleLabelSpan) return;
    // Replace only the leading text run (matching CbWindow.setTitle) so a
    // The suffix child is nested inside the title label and survives a
    // retitle untouched.
    this.titleLabelSpan.setLabel(text);
  }

  /** In-place editing of the titlebar label (`WindowHandle.beginTitleEdit`'s
   *  implementation — the label DOM is this frame's, so the mechanics live
   *  here and the handle delegates via the provider registered at
   *  construction). The frame owns the contenteditable attribute, the
   *  select-all range, focus, and the Enter/Escape/blur wiring; the program
   *  supplies the seed text and keeps every decision — writability,
   *  validation, draft promotion vs. rename, re-adding the dirty marker.
   *  Contract (per the #874 design doc): `onCommit(next)` on Enter or on
   *  blur with a changed value; `onCancel()` on Escape or blur with an
   *  unchanged value — the label is already back to a non-editable state
   *  when either fires. The returned Dispose cancels an edit still in
   *  flight and restores the label. W6 converts `installDocumentRename`
   *  onto this; until then it has no in-tree caller (an explicitly approved
   *  W2 deliverable, not speculative surface). */
  beginTitleEdit(opts: TitleEditOpts): Dispose {
    return this.titleLabelSpan?.beginEdit(opts) ?? (() => {});
  }

  /** Size the window so the body's CONTENT box is exactly w×h — same
   *  self-correcting chrome-math loop as CbWindow.setBodySize. */
  setBodySize(w: number, h: number): void {
    if (!(w > 0) || !(h > 0)) return;
    const body = this.bodyHost;
    for (let pass = 0; pass < 4; pass++) {
      const style = getComputedStyle(body);
      const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      const padY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
      const dw = w - (body.clientWidth - padX);
      const dh = h - (body.clientHeight - padY);
      if (Math.abs(dw) < 0.5 && Math.abs(dh) < 0.5) break;
      this.w(Math.round(this.node.offsetWidth + dw));
      this.h(Math.round(this.node.offsetHeight + dh));
    }
  }

  /** Set the outer height directly — the body host is a flex column, so a
   *  height:100%/flex child fills the space between chrome on its own
   *  (identical to CbWindow.applyHeight's comment). */
  applyHeight(h: number): void {
    // Mobile windows fill the screen via flex layout on the body host —
    // bypass (identical to CbWindow.applyHeight's isMobile() bypass; the
    // mode arrives as the injected `mobile` option).
    if (this.opts.mobile) return;
    this.h(h);
  }

  /** Raise this window: emits `onActivateIntent`, which the bound policy
   *  (js/window-manager's `bindWindowFrame`) maps to the real
   *  `bringToFront` — dims every other `.active` window, fans out to this
   *  window's group members, assigns z within the right band, and syncs the
   *  key-handler broker stack. Identical net behavior to a live
   *  `<yore-window>`'s `activate()`; an unbound surface raises nothing. */
  activate(): void {
    this.activateIntentE.emit();
  }

  /** Direct active-flag setter — for a caller (3c's WM bridge) that already
   *  did its own cross-window arbitration and just needs to paint this
   *  window's state, without re-raising its z. */
  setActive(active: boolean): void {
    this.node.classList.toggle("active", active);
  }

  /** Window-shade toggle. Same visual contract as CbWindow.toggleCollapse
   *  (body height animates to 0 / natural, outer height mirrors it when the
   *  window has an explicit height) — WITHOUT the cluster-member-shifting
   *  half (shiftMembers/shiftPanelHeights/columnMembersFor), which is
   *  Phase-3b cluster-docking territory. A single (non-clustered) window
   *  collapses/expands identically to the original. */
  toggleCollapse(): void {
    const body = this.bodyHost;
    const isCollapsed = this.node.classList.contains("collapsed");

    if (this.collapseHandler) {
      this.collapseHandler();
      this.collapseHandler = null;
    }

    const titlebarH = this.titlebarEl?.offsetHeight() ?? 0;
    const bordersV = this.node.offsetHeight - this.node.clientHeight;
    const collapsedH = titlebarH + bordersV;
    const hadHeight = !!this.node.style.getPropertyValue("height");

    if (isCollapsed) {
      this.node.classList.remove("collapsed");
      const stored = parseFloat(this.node.dataset.collapsedFromHeight || "");
      const target = stored ? Math.max(0, stored - collapsedH) : body.scrollHeight;
      body.style.height = "0px";
      void body.offsetHeight;
      body.style.transition = "height 0.15s ease";
      body.style.height = target + "px";
      if (hadHeight) {
        this.node.style.setProperty("transition", "height 0.15s ease");
        this.h(stored || collapsedH + target);
        delete this.node.dataset.collapsedFromHeight;
      }
      let off: () => void = () => {};
      const onEnd = (e: Event) => {
        if ((e as TransitionEvent).propertyName !== "height") return;
        body.style.removeProperty("height");
        body.style.removeProperty("transition");
        off();
        this.collapseHandler = null;
        this.node.style.removeProperty("transition");
      };
      off = listen(body, "transitionend", onEnd);
      this.collapseHandler = off;
    } else {
      const fullOuterH = this.node.offsetHeight;
      const oldH = body.offsetHeight;
      body.style.height = oldH + "px";
      void body.offsetHeight;
      this.node.classList.add("collapsed");
      body.style.transition = "height 0.15s ease";
      body.style.height = "0px";
      if (hadHeight) {
        this.node.dataset.collapsedFromHeight = String(fullOuterH);
        this.node.style.setProperty("transition", "height 0.15s ease");
        this.h(collapsedH);
      }
      let off: () => void = () => {};
      const onEnd = (e: Event) => {
        if ((e as TransitionEvent).propertyName !== "height") return;
        body.style.removeProperty("transition");
        off();
        this.collapseHandler = null;
        this.node.style.removeProperty("transition");
      };
      off = listen(body, "transitionend", onEnd);
      this.collapseHandler = off;
    }
  }

  /** Append a widget's element into the body shadow root (or queue it until
   *  `mountToContent` attaches the shadow). Not part of yore-window's API —
   *  yore-window's equivalent is "author-supplied light-DOM children before
   *  connect", which has no toolkit analog (widgets compose via `.child()`
   *  after construction) — this is the seam a 3c caller / this file's own
   *  verification harness uses to put content in the window. */
  body(w: Widget | WidgetNode): this {
    this.bodyContent.child(w);
    return this;
  }

  /** Add either a toolkit body or a raw DOM node at the host boundary. The
   * shell keeps the legacy Widget check here so app-mount does not need to
   * import a private widget implementation just to classify old callers. */
  appendBody(part: unknown): this {
    if (!part) return this;
    if (part instanceof Widget || part instanceof WidgetNode) return this.body(part);
    this.appendBodyNode(part);
    return this;
  }

  /** Append a raw DOM node (not a toolkit Widget) into the body shadow root,
   *  or queue it until `mountToContent` attaches the shadow. This is the
   *  seam the CLASSIC (non-toolkit) `mountWindow` bridge (js/app-mount.js)
   *  uses to host a legacy app's arbitrary body Node(s) — those apps predate
   *  the toolkit and hand mountWindow a raw Element/DocumentFragment, not a
   *  `Widget`. No disposal wiring (unlike `body(widget)`) since a raw node
   *  has no `.dispose()` contract; the classic app owns its own teardown.
   *  Typed `unknown` (the raw-body escape hatch survives, its TYPE doesn't
   *  cross this layer — Decision 7); resolved to a node right here. */
  appendBodyNode(node: unknown): void {
    this.bodyContent.appendNative(node);
  }

  /** Mount into the desktop root (or a caller-supplied container — the
   *  verification harness, and app-mount.js's modal path, which passes the
   *  fixed-position `.yore-modal-host` div created by
   *  window-manager/dialog-host.js's `createModalHost()` so the shadow root
   *  attaches directly into its real home; no reparent-after-mount, unlike
   *  the pre-epic-#420-PR2 native-<dialog> path this replaced). Attaches the
   *  body's shadow root HERE — mirroring
   *  yore-window's connectedCallback timing, where `_appSheets` must be set
   *  on the instance before the element is inserted
   *  (`win._appSheets = sheets; document.body.appendChild(win)`).
   *  Mount is MECHANICS only (#874 W2): WM registration, the removal watch,
   *  and the html-in-canvas wrap are all policy, bound/done by app-mount +
   *  js/window-manager's `bindWindowFrame` right after this returns.
   *  Idempotent. */
  mountToContent(container?: HTMLElement | DocumentFragment): this {
    if (this.mounted) return this;
    this.mounted = true;
    const shadow = this.bodyHost.attachShadow({ mode: "open" });
    if (this._appSheets) shadow.adoptedStyleSheets = this._appSheets;
    this._contentRoot = shadow;
    this.bodyContent.mountIn(shadow);
    (container ?? desktopRoot()).appendChild(this.node);
    return this;
  }

  // ── Activation (pointerdown → activate, minus cross-window arbitration) ──
  private wireActivation(): void {
    let swallowClick = false;
    this.own(
      listenDelegated(this.node, "pointerdown", (t) => {
        if (t.closest("yore-close, yore-minimize, yore-collapse")) return;
        const wasInactive = !this.node.classList.contains("active");
        this.activate();
        if (wasInactive && !t.closest("yore-titlebar")) swallowClick = true;
      }),
    );
    // Capture phase: the swallow guard must beat the app's own click handlers.
    this.own(
      listenDelegated(
        this.node,
        "click",
        (_t, e) => {
          if (swallowClick) {
            e.preventDefault();
            e.stopPropagation();
            swallowClick = false;
          }
        },
        { capture: true },
      ),
    );
  }

  // ── Drag ── (Widget.draggable() primitive + drag-math's snap — see the
  // class doc comment for how the motion differs from yore-window's separate
  // transform-overlay technique)
  //
  // The frame moves ITSELF (clamped by the injected policy, snapped per the
  // injected pref) and reports the gesture as value events. Everything that
  // used to live inline here about OTHER windows — the cluster dock-subtree
  // carry, detach marking, re-dock-on-drop — is the drag policy's now
  // (js/window-manager/cluster.ts's `bindClusterDrag`, subscribed to these
  // events for grouped windows), and the Compiz wobble decoration is bound
  // by js/window-manager's `bindWindowFrame`. A WindowSurface never
  // repositions a sibling.
  private wireDrag(): void {
    // Mobile: app windows are locked to maximized; only utility windows
    // (popover dialogs) remain draggable so they can be repositioned.
    // The mobile mode never flips live (injected once at construction), so
    // a one-time skip of the wiring is equivalent to a per-pointerdown check.
    if (this.opts.mobile && !this.opts.utility) return;
    const dragAnywhere = !!this.opts.dragAnywhere;
    const wholeWindowSource = !this.titlebarEl || dragAnywhere;
    const handle: Widget = wholeWindowSource ? this : (this.titlebarEl as Widget);
    // `:is(yore-close, yore-minimize, yore-maximize, yore-collapse)` = the close/minimize/collapse squares.
    // = a document window's title pill, which is a CLICK TARGET (opens the
    // document menu, wired in app-mount.js) — starting a drag from it swallows
    // the click (draggable() preventDefaults + captures the pointer on
    // pointerdown), so the menu never opens. Excluding it here restores the
    // click while the rest of the titlebar stays a drag handle. On a
    // non-document window the plain title span carries no such marker, so it
    // keeps dragging the window as before.
    const ignoreParts = [
      ":is(yore-close, yore-minimize, yore-maximize, yore-collapse)",
      "[data-document-title]",
    ];
    if (wholeWindowSource) {
      ignoreParts.push(
        "textarea",
        "input",
        "button",
        "select",
        '[contenteditable=""]',
        '[contenteditable="true"]',
        "yore-resize",
        "[data-no-drag]",
      );
    }
    const ignore = ignoreParts.join(", ");

    let startLeft = 0;
    let startTop = 0;

    this.draggable({
      handle,
      ignore,
      // Injected live pref (Appearance → Snap windows to grid).
      snap: () => (this.snapToGrid?.() ? CELL : 0),
      cursor: dragAnywhere ? "var(--cursor-grabbing)" : undefined,
      onStart: (info) => {
        const origin = windowHandle(this.node).frame();
        startLeft = origin.left;
        startTop = origin.top;
        this.node.style.transition = "none";
        this.node.classList.add("dragging");
        if (dragAnywhere) toggleRootClass("yore-window-dragging", true);
        this.dragStartE.emit({ pointer: { x: info.x, y: info.y }, frame: origin });
      },
      onMove: (info) => {
        const rawL = startLeft + info.dx;
        const rawT = startTop + info.dy;
        const { left, top } = this.dragClamp
          ? this.dragClamp(rawL, rawT)
          : { left: rawL, top: rawT };
        this.left(left);
        this.top(top);
        // Report the APPLIED (clamped) position — the cluster policy carries
        // siblings by exactly the delta the head really moved ("clamping the
        // lead clamps the whole cluster"). Payload built only when someone
        // is listening: the ungrouped-window common case pays nothing.
        if (this.dragMoveE.size) {
          const f = windowHandle(this.node).frame();
          this.dragMoveE.emit({
            frame: { ...f, left, top },
            delta: { x: left - startLeft, y: top - startTop },
          });
        }
      },
      onEnd: () => {
        this.node.style.transition = "";
        this.node.classList.remove("dragging");
        this.node.classList.add("settling");
        if (dragAnywhere) toggleRootClass("yore-window-dragging", false);
        // Snap fully onto the grid on release (yore-window resets its
        // transform-overlay to 0 here; we instead resolve the position
        // itself to the pure snapped value — see the class doc comment).
        // When snap-to-grid is off, leave the free-dragged position alone.
        const cur = windowHandle(this.node).frame();
        const doSnap = !!this.snapToGrid?.();
        const snappedL = doSnap ? snapToCell(cur.left, CELL) : cur.left;
        const snappedT = doSnap ? snapToCell(cur.top, CELL) : cur.top;
        if (doSnap) {
          this.left(snappedL);
          this.top(snappedT);
        }
        setTimeout(() => this.node.classList.remove("settling"), SETTLE_MS);
        this.node.classList.remove("snapped");
        delete this.node.dataset.snapRegion;
        // End of gesture: the cluster policy settles any carried siblings
        // inside this emit (their own settle classes, re-dock-on-drop, and
        // per-member emitGeomSettled), THEN the head announces its settle,
        // then the wobble decoration releases — same order the inline code
        // kept (binding order in app-mount puts the wobble binder last).
        this.dragEndE.emit({ frame: { ...cur, left: snappedL, top: snappedT } });
        windowHandle(this.node).emitGeomSettled();
      },
    });
  }

  // ── Resize ── (same Widget.draggable() + drag-math reuse as drag)
  private wireResize(handleWidget: Widget): void {
    // Mobile: app windows are locked to maximized — no manual resize.
    // Utility windows keep their handle so popover dialogs can grow.
    if (this.opts.mobile && !this.opts.utility) return;
    let startW = 0;
    let startH = 0;
    let minW = 220;
    let minH = 60;
    let aspect: { r: number; chromeW: number; chromeH: number } | null = null;
    const yOnly = !!this.opts.resizeY;

    handleWidget.draggable({
      axis: yOnly ? "y" : "both",
      snap: () => (this.snapToGrid?.() ? CELL : 0),
      onStart: () => {
        // A resize wobbles too (Compiz does) — the bound wobble decoration
        // listens on onResizeStart/onResizeEnd, pinned at the origin corner.
        this.resizeStartE.emit();
        startW = this.node.offsetWidth;
        startH = this.node.offsetHeight;
        minW =
          this.opts.minWidth === "content"
            ? this.measureContentMin().w
            : (this.opts.minWidth as number) || 220;
        minH =
          this.opts.minHeight === "content"
            ? this.measureContentMin().h
            : (this.opts.minHeight as number) || 60;
        aspect = null;
        if (this.opts.aspectBody && !yOnly) {
          const [aw, ah] = this.opts.aspectBody.split("/").map(Number);
          if (aw > 0 && ah > 0) {
            aspect = {
              r: ah / aw,
              chromeW: startW - this.bodyHost.offsetWidth,
              chromeH: startH - this.bodyHost.offsetHeight,
            };
          }
        }
      },
      onMove: (info) => {
        const rawW = yOnly ? startW : Math.max(minW, startW + info.dx);
        const w = Math.max(minW, rawW);
        const h = aspect
          ? Math.round((w - aspect.chromeW) * aspect.r) + aspect.chromeH
          : Math.max(minH, startH + info.dy);
        if (!yOnly) this.w(w);
        if (yOnly) {
          const th = this.titlebarEl?.offsetHeight() ?? 0;
          this.h(h);
          this.bodyHost.style.setProperty("height", h - th + "px");
        } else {
          this.applyHeight(h);
        }
        if (this.resizeMoveE.size) {
          this.resizeMoveE.emit({ frame: windowHandle(this.node).frame() });
        }
      },
      onEnd: () => {
        this.node.classList.add("settling");
        this.node.classList.remove("snapped");
        delete this.node.dataset.snapRegion;
        setTimeout(() => this.node.classList.remove("settling"), SETTLE_MS);
        this.resizeEndE.emit({ frame: windowHandle(this.node).frame() });
        windowHandle(this.node).emitGeomSettled();
      },
    });
  }

  // Same measurement technique as yore-window's measureContentMin: briefly
  // swap to min-content, read, restore — synchronous, no intermediate paint.
  private measureContentMin(): { w: number; h: number } {
    const body = this.bodyHost;
    const prev = {
      bodyW: body.style.getPropertyValue("width"),
      bodyH: body.style.getPropertyValue("height"),
      winW: this.node.style.getPropertyValue("width"),
      winH: this.node.style.getPropertyValue("height"),
    };
    body.style.width = "min-content";
    body.style.height = "min-content";
    this.node.style.setProperty("width", "min-content");
    this.node.style.setProperty("height", "min-content");
    const w = this.node.offsetWidth;
    const h = this.node.offsetHeight;
    body.style.width = prev.bodyW;
    body.style.height = prev.bodyH;
    this.node.style.setProperty("width", prev.winW);
    this.node.style.setProperty("height", prev.winH);
    return { w, h };
  }
}

export type { ClickInfo };
