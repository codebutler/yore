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
// ── Surface vs. #content mount ──
// `sdk/gui/surface.ts`'s `Surface` is a `position: fixed` host that mounts
// into `document.body` — the floating-layer convention for menus/dialogs/
// popovers, which must escape every window's stacking context. A yore-window
// is the OPPOSITE: `position: absolute` inside `#content` (the desktop
// surface), sharing that container's stacking context with every other
// window and the desktop background/icons. Subclassing `Surface` directly
// would fight its `position: fixed` + `mountToBody()` — both wrong for a
// window. So `WindowSurface` extends `Box` (a plain positionable div) and
// only BORROWS `Surface`'s z-band table (`Z_BANDS` from surface.ts), which
// already documents 1:1 parity with yore-window.js's own scheme (desktop 10,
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
// ── WM integration (real, but partial) ──
// Two genuinely stateful, cross-window WM pieces are reused via a lazy
// dynamic import (`../../js/window-manager/index.ts`) rather than
// reimplemented — the same "sdk/gui has no static js/ edge" seam
// surface.ts's Popover uses for js/app-styles.js / js/keyboard.js:
//   - `clampToViewport(win, left, top)` — the real drag-time viewport clamp
//     (working-area aware, struts-aware). It only reads `win.offsetWidth`
//     and the shared working-area/strut state, so it works unmodified on a
//     WindowSurface's plain `<div>`.
//   - `nextWindowZ`/`nextStickyZ`/`nextAlwaysOnTopZ` — the real z-index
//     counters, so a WindowSurface's z-index lands in the same monotonic
//     sequence as every live yore-window (interleaving correctly if both kinds
//     are ever on screen at once, e.g. mid-migration in 3c).
// What's NOT reused: `bringToFront`'s cross-window arbitration (dimming
// every OTHER `.active` window, group-member fan-out, shadow-overlap
// z-ordering). That function is written directly against
// `document.querySelectorAll("yore-window...")` — it cannot see a
// WindowSurface's `<div>` today. `activate()` below does the parts that are
// self-contained (raise this window's own z, mark `.active`) and exposes an
// `onActivate` hook so a caller (3c's mount bridge) can layer the real
// cross-window arbitration on top once the WM's selectors are generalized
// past the `yore-window` tag name. This is the single biggest known gap; see
// the class doc comment below for the full deviation ledger.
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

import { Box, Widget, Span, type ClickInfo } from "./toolkit.ts";
import { Z_BANDS, type ZBand } from "./surface.ts";
import { snapToCell } from "./drag-math.ts";
import { createEl, type El } from "../platform/dom.ts";
import { windowHandle } from "../platform/window.ts";
import { snapEnabled } from "../../js/window-snap-prefs.ts";

// Desktop grid unit. Mirrors js/state.js's `CELL` (10) — a pure, effectively
// frozen constant, so it's hardcoded here rather than dynamically imported,
// the same call surface.ts makes for its own `EDGE_MARGIN` (matching
// js/menu.js's). Only genuinely STATEFUL cross-window pieces (z-counters,
// viewport clamp) go through the dynamic import below; a bare number does
// not need module-graph decoupling.
const CELL = 10;
const SETTLE_MS = 200;

// Mobile gate. `js/mobile.js`'s `isMobile()` is the single source of truth
// for this signal (evaluated once at boot — mode does not flip live) and
// stamps `html.mobile`; this file has no static `js/` edge (see the header
// comment), so it reads the same underlying class directly rather than
// importing the helper. Keep in sync if js/mobile.js's detection class name
// ever changes.
function isMobileMode(): boolean {
  return document.documentElement.classList.contains("mobile");
}

// The `_keyHandler` expando `js/window-manager/index.js` reads/writes
// directly off a raw window DOM element (found via `WINDOW_SEL`) — same
// shape a real `<yore-window>` carries. Declared once here rather than an
// inline cast at each use site.
type WindowElement = HTMLElement & {
  _keyHandler?: ((e: KeyboardEvent) => boolean | void) | null;
};

// ── Lazy js/ seam (stateful WM pieces only — see the header comment) ──
interface WindowManagerModule {
  nextWindowZ(): number;
  nextStickyZ(): number;
  nextAlwaysOnTopZ(): number;
  clampToViewport(win: HTMLElement, left: number, top: number): { left: number; top: number };
  /** Real cross-window activation arbitration (js/window-manager/index.js) —
   *  dims every other `.active` window, fans out to group members, assigns
   *  z within the right band, and syncs the keyboard-handler stack. Already
   *  tag-agnostic (Phase 3b's `WINDOW_SEL`), so it works unmodified on a
   *  WindowSurface's `.yore-window` element. */
  bringToFront(win: HTMLElement): void;
  /** Refreshes the keyboard-handler broker stack if `win` is the active
   *  window. Called after `_keyHandler` changes (mirrors CbWindow's
   *  `setKeyHandler` → `syncWindowKeyHandler(this)`). */
  syncWindowKeyHandler(win: HTMLElement): void;
  /** The taskbar's ENTIRE source of truth for "which windows exist"
   *  (js/window-manager/index.js's `windows` Set) — normally populated by
   *  `<yore-window>`'s connectedCallback/disconnectedCallback (custom-element
   *  lifecycle hooks a plain `.yore-window` div has no equivalent of). See
   *  `mountToContent`/`watchForDisconnect` below for how a WindowSurface
   *  fills this gap. */
  registerWindow(win: HTMLElement): void;
  unregisterWindow(win: HTMLElement): void;
}
let wmPromise: Promise<WindowManagerModule> | null = null;
function loadWindowManager(): Promise<WindowManagerModule> {
  return (wmPromise ??= import("../../js/window-manager/index.ts") as Promise<WindowManagerModule>);
}

// ── Lazy js/ seam: window-actions.js (close/minimize/maximize/snap) ──
// The close/minimize/maximize titlebar buttons must go through the REAL
// window-actions.js functions — not a naive local imitation — because those
// functions own real cross-cutting behavior a button click can't skip: the
// unsaved-changes confirm + `yore.window.before-close` emit + the app's
// `_closeAction` override (closeWindow), the FLIP-morph-into-the-taskbar-
// button animation (minimizeWindow), and the genie/instant maximize morph +
// pre-maximize rect stash (toggleMaximize). `<yore-window>`'s own delegators
// (js/components/yore-window.js) call these same functions — a WindowSurface's
// buttons must match exactly, or minimize/close/maximize silently regress to
// a bare class toggle with no FLIP morph, no dirty-check, no `_closeAction`.
interface WindowActionsModule {
  // Return value intentionally untyped (`unknown`) — every call site here
  // fires-and-forgets via `.then()` without consuming the result.
  closeWindow(win: HTMLElement): unknown;
  minimizeWindow(win: HTMLElement): void;
  toggleMaximize(win: HTMLElement): void;
  snapWindow(win: HTMLElement, region: string): void;
}
let waPromise: Promise<WindowActionsModule> | null = null;
function loadWindowActions(): Promise<WindowActionsModule> {
  return (waPromise ??= import("../../js/window-actions.ts") as Promise<WindowActionsModule>);
}

// ── Lazy js/ seam: window-manager/cluster.js (dock-subtree drag carry) ──
// Carries a cluster's docked subordinates along with the lead during a
// drag, and re-runs the classic re-dock-on-drop detection — ported from
// yore-window.js's classic `_wireDrag` (git rev 74837b40; see
// js/window-manager/cluster.js's header comment for the full ledger of
// which behavior moved where). Only loaded for a grouped window (see
// `wireDrag`'s `this.opts.group` guard below) — an ungrouped window (the
// overwhelming majority) never touches this import or the per-move work
// it enables.
interface DockTarget {
  target: HTMLElement;
  side: string;
}
interface ClusterModule {
  ensureDefaultDocks(groupName: string): void;
  collectDockSubtree(node: HTMLElement): HTMLElement[];
  isDescendantOf(candidate: HTMLElement, ancestor: HTMLElement): boolean;
  findDockTarget(dragged: HTMLElement): DockTarget | null;
  saveClusterDocks(groupName: string): void;
  reflowCluster(groupName: string): void;
}
let clusterPromise: Promise<ClusterModule> | null = null;
function loadCluster(): Promise<ClusterModule> {
  return (clusterPromise ??=
    import("../../js/window-manager/cluster.ts") as Promise<ClusterModule>);
}

// ── Lazy js/ seam: window-effects/wobbly.js (Compiz wobbly drag/resize) ──
// Purely decorative, and deliberately fire-and-forget: `beginWobble` returns
// null whenever it can't run (html-in-canvas hosts off, effect disabled, the
// window not wrapped) and the gesture proceeds exactly as it always did. The
// window's real geometry is never touched by the effect — the wobble is a GL
// overlay drawn from the window's own host bitmap, so drag/resize/snap/dock
// logic below is unaware of it.
//
// Loaded on the first pointerdown of a gesture rather than at construction so
// a session that never drags a window never fetches the shader code; the
// first drag may therefore start a frame or two into the gesture (the module
// is cached from then on).
interface WobbleHandleLike {
  anchorAt(x: number, y: number): void;
  release(): void;
  cancel(): void;
}
interface WobblyModule {
  beginWobble(win: HTMLElement, grab: { x: number; y: number } | null): WobbleHandleLike | null;
}
let wobblyPromise: Promise<WobblyModule> | null = null;
function loadWobbly(): Promise<WobblyModule> {
  return (wobblyPromise ??= import("../../js/window-effects/wobbly.ts") as Promise<WobblyModule>);
}

/**
 * Start a wobble for a gesture that has already begun (`grab` = the pointer,
 * or null to pin the window's origin corner — see `beginWobble`). Returns the
 * `end` call the gesture's `onEnd` makes, written so the caller never has to
 * think about the import landing after the gesture already finished.
 */
function wobbleGesture(win: HTMLElement, grab: { x: number; y: number } | null) {
  let handle: WobbleHandleLike | null = null;
  let ended = false;
  void loadWobbly()
    .then((m) => {
      if (ended) return;
      handle = m.beginWobble(win, grab);
    })
    .catch(() => {
      /* decoration — a failed import must not break dragging */
    });
  return {
    end() {
      ended = true;
      handle?.release();
    },
  };
}

// ── Lazy js/ seam: menu.js (right-click snap menu on the maximize button) ──
interface MenuItemSpec {
  label?: string;
  icon?: string;
  current?: boolean;
  action?: () => void;
  separator?: boolean;
}
interface MenuModule {
  openMenu(opts: { x: number; y: number; items: MenuItemSpec[] }): void;
}
let menuPromise: Promise<MenuModule> | null = null;
function loadMenu(): Promise<MenuModule> {
  return (menuPromise ??= import("./menu.ts") as unknown as Promise<MenuModule>);
}

// macOS-style split-screen tiling menu — mirrors yore-window.js's SNAP_MENU /
// openSnapMenu (js/components/yore-window.js), opened on a right-click of the
// maximize button. Kept as a small local const rather than importing
// yore-window.js's copy (not exported, and yore-window.js is Phase 3e's file —
// out of scope to touch here).
const SNAP_MENU: Array<
  { separator: true } | { separator: false; region: string; label: string; icon: string }
> = [
  { separator: false, region: "left", label: "Tile Window Left", icon: "px-snap-left" },
  { separator: false, region: "right", label: "Tile Window Right", icon: "px-snap-right" },
  { separator: false, region: "top", label: "Tile Window Top", icon: "px-snap-top" },
  { separator: false, region: "bottom", label: "Tile Window Bottom", icon: "px-snap-bottom" },
  { separator: true },
  { separator: false, region: "top-left", label: "Top Left", icon: "px-snap-top-left" },
  { separator: false, region: "top-right", label: "Top Right", icon: "px-snap-top-right" },
  { separator: false, region: "bottom-left", label: "Bottom Left", icon: "px-snap-bottom-left" },
  {
    separator: false,
    region: "bottom-right",
    label: "Bottom Right",
    icon: "px-snap-bottom-right",
  },
];

// Converts one SNAP_MENU row into a MenuItemSpec — a plain `if` (rather than
// a ternary inline in the `.map()` callback) so TS's discriminated-union
// narrowing on `m.separator` reliably applies to `m.region`/`label`/`icon`.
function snapMenuItem(
  m: (typeof SNAP_MENU)[number],
  currentRegion: string | undefined,
  snap: (region: string) => void,
): MenuItemSpec {
  if (!("region" in m)) return { separator: true };
  return {
    label: m.label,
    icon: m.icon,
    current: currentRegion === m.region,
    action: () => snap(m.region),
  };
}

// ── WM registration bridge (register on mount / unregister on removal) ──
// `<yore-window>` gets this for free from custom-element connectedCallback/
// disconnectedCallback — js/window-manager/index.js's `windows` Set is the
// taskbar's ENTIRE source of truth for which windows exist (task buttons,
// the mutation-driven live re-render), so a WindowSurface that never
// registers would simply never get a task button. A plain `<div>` has no
// native connect/disconnect hook, so `mountToContent()` below registers
// explicitly, and this single SHARED (one per page, not per window)
// MutationObserver detects removal by re-checking every live WindowSurface's
// `el.isConnected` after any DOM mutation, deferred by a microtask — mirrors
// `<yore-window>`'s own disconnectedCallback, which defers the SAME
// `isConnected` recheck so a permanent wrap into a nested `yore-win-host`
// canvas (html-canvas.js's `wrapWindow`, which moves the element under a
// host that stays in the same parent — so `isConnected` stays true) never
// causes a false unregister. A shallow per-container observer would get
// this wrong: it would see the wrap as a removal from the original
// container even though the element never left the document.
const liveSurfaces = new Set<WindowSurface>();
let disconnectObserver: MutationObserver | null = null;
function watchForDisconnect(surface: WindowSurface): void {
  liveSurfaces.add(surface);
  if (!disconnectObserver) {
    disconnectObserver = new MutationObserver(() => {
      queueMicrotask(() => {
        for (const s of liveSurfaces) {
          if (!s.el.isConnected) {
            liveSurfaces.delete(s);
            void loadWindowManager().then((wm) => wm.unregisterWindow(s.el));
          }
        }
      });
    });
    disconnectObserver.observe(document.body, { childList: true, subtree: true });
  }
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
// js/apps/**), so `.rootCss()` — normally an app-forbidden escape hatch — is
// its sanctioned use: the few things inline fluent styles can't express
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
.yore-window-titlebar {
  cursor: var(--cursor-grab);
  touch-action: none;
}
.yore-window-titlebar:active {
  cursor: var(--cursor-grabbing);
}
.yore-window:not(.active) .yore-window-titlebar {
  background: none !important;
}
.yorew-btn {
  display: block;
  position: relative;
  flex: 0 0 auto;
  cursor: var(--cursor-pointer);
}
.yorew-btn:active {
  background: color-mix(in srgb, rgb(var(--c-fg)) 10%, var(--bg-button));
}
.yorew-btn::after,
.yorew-btn::before {
  content: "";
  position: absolute;
  opacity: 0;
  transition: opacity 0.15s ease;
}
.yorew-btn:hover::after {
  opacity: 1;
}
.yorew-btn--close::after {
  inset: 0;
  background-color: rgb(var(--c-fg));
  mask: url(${CLOSE_ICON}) center/contain no-repeat;
  -webkit-mask: url(${CLOSE_ICON}) center/contain no-repeat;
}
.yorew-btn--min::after {
  left: 2px;
  right: 2px;
  bottom: 1px;
  height: 1px;
  background: currentColor;
}
.yorew-btn--max::after {
  inset: 1px;
  background-color: currentColor;
  mask: url(${MAXIMIZE_ICON}) center/contain no-repeat;
  -webkit-mask: url(${MAXIMIZE_ICON}) center/contain no-repeat;
}
.yorew-btn--collapse::after {
  left: 2px;
  right: 2px;
  top: 50%;
  height: 1px;
  background: currentColor;
  transform: translateY(-50%);
}
.yore-window.collapsed .yorew-btn--collapse::after {
  display: none;
}
.yore-window.collapsed .yorew-btn--collapse::before {
  left: 2px;
  right: 2px;
  top: 50%;
  height: 1px;
  background: transparent;
  transform: translateY(-50%);
  box-shadow: 0 -2px 0 currentColor, 0 2px 0 currentColor;
}
.yore-window.collapsed .yorew-btn--collapse:hover::before {
  opacity: 1;
}
.yore-window-resize {
  touch-action: none;
  background-repeat: no-repeat;
  background-position: center;
  background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><path stroke='%23284870' stroke-opacity='0.6' stroke-width='1' fill='none' d='M2 9 L9 2 M5 9 L9 5 M8 9 L9 8'/></svg>");
}
@media (prefers-color-scheme: dark) {
  .yore-window-resize {
    background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><path stroke='%23a0c8ff' stroke-opacity='0.5' stroke-width='1' fill='none' d='M2 9 L9 2 M5 9 L9 5 M8 9 L9 8'/></svg>");
  }
}
.yore-window.collapsed .yore-window-resize,
.yore-window.maximized .yore-window-resize {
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
.yore-window[skin="paper"]:not(.active) .yore-window-titlebar {
  display: none !important;
}
.yore-window[skin="paper"]:not(.active) .yore-window-resize {
  opacity: 0;
  pointer-events: none;
}
.yore-window[skin="paper"].active .yore-window-resize {
  opacity: 1;
}
.yore-window[skin="paper"] .yorew-btn--collapse {
  display: none;
}
/* Close glyph recolor (accent, not --c-fg) — the box border/fill are set
 * inline above; the glyph itself is a pseudo-element (.yorew-btn--close::after's
 * mask), which CSS must own. Not .active-dependent, but co-located with the
 * rest of the paper block; wins over the base rule by source order (same
 * specificity, no !important needed since neither side is inline). */
.yore-window[skin="paper"] .yorew-btn--close::after {
  background-color: rgb(var(--c-accent));
}
/* Active titlebar: punch the stripe pattern up from 0.25 to 0.5 so the
 * accent reads as a clearly colored header strip. Both properties are set
 * inline at construction (the default 0.25 stripe + the accent border-
 * bottom), so overriding them for the active+paper case needs !important —
 * same reasoning as the general ":not(.active) .yore-window-titlebar
 * {background: none !important}" rule above. */
.yore-window[skin="paper"].active .yore-window-titlebar {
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
  .yore-window[skin="paper"] .yore-window-title {
    background: color-mix(in srgb, rgb(var(--c-accent)) 28%, black) !important;
    color: color-mix(in srgb, rgb(var(--c-accent)) 60%, white) !important;
  }
  .yore-window[skin="paper"] .yorew-btn--close {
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
.yore-window.wl-csd .yore-window-titlebar {
  display: none !important;
}
/* Late CSD flip (geometry insets after an SSD mount) must also drop pc's
 * resize grip — it is created at mount when noResize is false. */
.yore-window.wl-csd .yore-window-resize {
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
html.mobile .yore-window:not(.yore-dialog) > .yore-window-titlebar {
  display: none !important;
}
html.mobile .yore-window > .yore-window-resize {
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
.yore-window.yore-dialog .yore-window-titlebar { cursor: var(--cursor-default); }

/* No roll-up affordance on a dialog — WindowSurface always stamps a
 * yore-collapse button, so suppress it. Close is the only chrome button
 * (minimize/maximize are suppressed at mount via noMinimize/noMaximize). */
.yore-window.yore-dialog .yorew-btn--collapse { display: none; }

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
.yore-window.yore-dialog:not(.active) .yore-window-titlebar,
.yore-window.yore-run-dialog:not(.active) .yore-window-titlebar {
  background: repeating-linear-gradient(
    0deg, transparent 0px, transparent 1px,
    rgb(var(--c-accent) / 0.25) 1px, rgb(var(--c-accent) / 0.25) 2px
  ) !important;
}
.yore-window.yore-dialog:not(.active) .yore-title,
.yore-window.yore-run-dialog:not(.active) .yore-title { background: var(--bg-button); }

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
html.mobile .yore-dialog .yore-window-titlebar {
  height: 44px !important;
  padding: 0 8px !important;
  flex: 0 0 auto;
}
html.mobile .yore-dialog .yore-title {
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

  onClose?: () => void;
  onMinimize?: () => void;
  onMaximize?: () => void;
  /** WM integration seam (see the header comment): called at the end of
   *  `activate()`, after this surface's own z/`.active` bookkeeping, so a
   *  caller can layer real cross-window arbitration (dim other windows,
   *  group fan-out) on top once the WM knows about WindowSurface elements. */
  onActivate?: (surface: WindowSurface) => void;
  onGeomChanged?: () => void;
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
    this.cls("yorew-btn").cls(`yorew-btn--${kind}`);
    this.w(size).h(size);
    this.border("rgb(var(--c-fg) / 0.7)");
    this.bg("var(--bg-button)");
    this.color("rgb(var(--c-fg) / 0.7)");
    this.rootCss(FRAME_CSS);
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
 *   - Cluster docking (reflow/placeDocked/findDockTarget) is NOT ported —
 *     tracked separately; a WindowSurface never repositions a sibling.
 *   - Cross-window activation arbitration IS wired: `activate()` calls the
 *     real `bringToFront(this.el)` (js/window-manager/index.js — tag-
 *     agnostic since Phase 3b), so a WindowSurface dims every other active
 *     window, fans out to its group, and syncs the key-handler stack
 *     exactly like a live `<yore-window>`. `onActivate` still fires after, for
 *     any caller-side extension.
 *   - Document-window title chrome (file-icon / label / suffix / rename
 *     chevron / click target) IS built, with the SAME light-DOM shape
 *     yore-window.js stamps: `yore-titlebar > .yore-title > .yore-title-label`
 *     (optionally preceded by `.yore-title-icon` and followed by
 *     `.yore-title-chevron`; a `.yore-title-suffix` sits inside `.yore-title-
 *     label`). `js/document-window.js`'s `installDocumentRename` and
 *     `js/app-mount.js`'s document-menu click wiring both query this shape
 *     UNCHANGED. The titlebar/close/minimize/maximize/collapse/resize
 *     elements are also given their classic TAG names (`yore-titlebar`,
 *     `yore-close`, `yore-minimize`, `yore-maximize`, `yore-collapse`, `yore-resize`,
 *     `yore-body` for the body host) alongside their `yorew-*`/`yore-window-*`
 *     styling classes — free of charge for any global (non-shadow) stylesheet
 *     keyed on those descendant tags (this file's own dialog-frame FRAME_CSS
 *     rules — see below — `.yore-window-titlebar`/`.yorew-btn--collapse`/
 *     `.yore-title`; `css/yore-file-picker-dialog.css`'s `yore-body` rule) once its ROOT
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
export class WindowSurface extends Box {
  readonly name: string;
  _appSheets: CSSStyleSheet[] | null;
  _contentRoot: ShadowRoot | null = null;
  _instance: unknown = null;

  private opts: WindowSurfaceOptions;
  private titlebarEl: Widget | null = null;
  private bodyHost: El;
  private titleLabelSpan: Span | null = null;
  private mounted = false;
  private pendingBody: Node[] = [];
  private collapseHandler: (() => void) | null = null;
  private zSettled = false;

  constructor(opts: WindowSurfaceOptions) {
    super();
    this.opts = opts;
    this.name = opts.name;
    this._appSheets = opts.appSheets ?? null;

    this.cls("yore-window").cls("fade-in").cls("grid-highlight").rootCss(FRAME_CSS);
    this.node.setData("name", opts.name);
    if (opts.group) this.node.setData("group", opts.group);
    if (opts.groupLead) this.node.setData("groupLead", "1");
    if (opts.dockTo) this.node.setData("dockTo", opts.dockTo);
    if (opts.dockSide) this.node.setData("dockSide", opts.dockSide);
    if (opts.dockAlign) this.node.setData("dockAlign", opts.dockAlign);
    if (opts.minId) this.node.setData("minId", opts.minId);
    if (opts.utility) this.node.setData("utility", "1");
    if (opts.document) this.node.setData("document", "1");
    if (opts.resizeY) this.node.setData("resizeY", "1");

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
    this.node.attr("name", opts.name);
    if (opts.group) this.node.attr("group", opts.group);
    if (opts.groupLead) this.node.attr("group-lead", "");
    if (opts.minId) this.node.attr("min-id", opts.minId);
    if (opts.utility) this.node.attr("utility", "");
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
    if (opts.skin) this.node.attr("skin", opts.skin);
    if (opts.document) this.node.attr("document", "");
    if (opts.resizeY) this.node.attr("resize-y", "");
    if (opts.sticky) this.node.attr("sticky", "");
    if (opts.alwaysOnTop) this.node.attr("always-on-top", "");
    if (opts.noResize) this.node.attr("no-resize", "");
    if (opts.noClose) this.node.attr("no-close", "");
    if (opts.noMinimize) this.node.attr("no-minimize", "");
    if (opts.noMaximize) this.node.attr("no-maximize", "");
    if (opts.noTitlebar) this.node.attr("no-titlebar", "");
    if (opts.noActivate) this.node.attr("no-activate", "");
    if (opts.noTaskButton) this.node.attr("no-task-button", "");
    if (opts.dragAnywhere) this.node.attr("drag-anywhere", "");
    this.node.attr("label", opts.label ?? opts.name);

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
    const band: ZBand = opts.sticky ? "sticky" : opts.alwaysOnTop ? "alwaysOnTop" : "windowBase";
    this.z(Z_BANDS[band]);
    void loadWindowManager().then((wm) => {
      if (this.zSettled) return; // activate() already assigned a real z
      const z = opts.sticky
        ? wm.nextStickyZ()
        : opts.alwaysOnTop
          ? wm.nextAlwaysOnTopZ()
          : wm.nextWindowZ();
      this.z(z);
    });

    if (opts.minimized) this.cls("minimized");

    // ── Titlebar ──
    const wantTitlebar = !opts.noTitlebar;
    // Paper skin (Stickies) wears the SAME compact 14px/11px titlebar form
    // as a utility window, so it rides `compact` below for every metric
    // utility already drove — only its justify-content (flex-start, not
    // centered) and its per-widget accent coloring (close button, title
    // pill) are genuinely paper-specific. These are resolved HERE, inline,
    // at construction — not left to CSS — because inline style always wins
    // over a stylesheet rule of any specificity; a `.yore-window[skin="paper"]
    // .yore-window-titlebar { height: 14px }` rule could never override an
    // already-applied `.h(20)`. Only the genuinely RUNTIME-state-dependent
    // paper rules (things that toggle with `.active`, which isn't known at
    // construction time) live in FRAME_CSS below.
    const isPaper = opts.skin === "paper";
    const compact = opts.utility || isPaper || !!opts.compact;
    if (wantTitlebar) {
      const tb = new Widget("yore-titlebar")
        .cls("yore-window-titlebar")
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
        // (`.yorew-btn--close::after`'s mask color) stays CSS since it's a
        // pseudo-element (see the paper block in FRAME_CSS).
        if (isPaper) {
          b.border("rgb(var(--c-accent) / 0.75)");
          b.bg("color-mix(in srgb, rgb(var(--c-accent)) 18%, white)");
        }
        b.onClick(() => this.close());
        leftBtns.push(b);
      }
      if (!opts.noMinimize) {
        const b = new WinButton("min", btnSize);
        b.onClick(() => this.minimize());
        leftBtns.push(b);
      }
      if (!opts.noMaximize) {
        const b = new WinButton("max", btnSize);
        b.onClick(() => this.toggleMaximize());
        b.on("contextmenu", (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.openSnapMenu(b.el as HTMLElement);
        });
        leftBtns.push(b);
      }
      leftBtns.forEach((b, i) => {
        b.absolute()
          .top(btnTop)
          .left(leftStart + i * gap);
        tb.child(b);
      });

      const titleSpan = new Span()
        .cls("yore-window-title")
        .cls("yore-title")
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
      // non-interactive — reproduces `yore-window[skin="paper"] .yore-title`
      // verbatim. No fluent `transform` exists on Widget (nothing else has
      // needed centering-by-transform yet), so it's set directly on the
      // widget's own `.el.style` — the same "no Widget method for this one
      // property" escape hatch `virtualList`'s row positioning already uses.
      if (isPaper) {
        titleSpan.absolute().left("50%").noPointer();
        titleSpan.el.style.setProperty("transform", "translateX(-50%)");
      }
      if (!opts.document) titleSpan.upper();
      // Document-window chrome: file glyph + label + down chevron, with the
      // title itself acting as a click target (wired in app-mount, exactly
      // as it was for a real yore-window). `data-document-title` opts the
      // title span OUT of the titlebar's dblclick-to-collapse handler below
      // (a double-click there means "rename", per document-window.js's
      // installDocumentRename) — same marker yore-window.js stamps.
      if (opts.document) {
        titleSpan.attr("data-document-title", "");
        if (opts.documentIcon) {
          titleSpan.child(new Span().cls("yore-title-icon").cls("px-icon").cls(opts.documentIcon));
        }
      }
      const labelText = new Span(opts.label ?? opts.name).cls("yore-title-label");
      this.titleLabelSpan = labelText;
      if (opts.labelSuffix) {
        labelText.child(
          new Span(opts.labelSuffix).cls("yore-title-suffix").cls("yore-window-title-suffix"),
        );
      }
      titleSpan.child(labelText);
      if (opts.document) {
        titleSpan.child(new Span("▾").cls("yore-title-chevron"));
      }
      tb.child(titleSpan);

      const collapseBtn = new WinButton("collapse", btnSize);
      collapseBtn
        .absolute()
        .top(btnTop)
        .right(opts.utility ? 4 : 6);
      collapseBtn.onClick(() => this.toggleCollapse());
      tb.child(collapseBtn);

      this.child(tb);

      tb.on("dblclick", (e) => {
        const path = (e as MouseEvent).composedPath();
        if (
          path.some(
            (el) => el instanceof Element && el.closest?.(".yorew-btn, [data-document-title]"),
          )
        )
          return;
        this.toggleCollapse();
      });
    }

    // ── Body ── a plain host element; the shadow root attaches lazily in
    // `mountToContent()` (see that method's comment for why). Tagged
    // `yore-body` (like yore-window.js's real body host) so a global stylesheet
    // keyed on that descendant tag (css/yore-file-picker-dialog.css's
    // `yore-body { min-width/min-height }` rule) keeps matching once its root
    // selector is updated to the tag-agnostic union.
    this.bodyHost = createEl("yore-body");
    this.bodyHost.addClass("yore-window-body");
    this.bodyHost.style("flex", "1 1 auto");
    this.bodyHost.style("min-height", "0");
    this.bodyHost.style("display", "flex");
    this.bodyHost.style("flex-direction", "column");
    // `html.mobile` selectors can't cross the shadow boundary (the shadow
    // root attaches lazily in mountToContent below), so mirror the mobile
    // flag onto the body host itself, like yore-window.js's real body host
    // did. App shadow sheets target mobile overrides with
    // `:host([mobile]) …`.
    if (isMobileMode()) this.bodyHost.attr("mobile", "");
    this.node.append(this.bodyHost);

    // ── Resize handle ──
    if (!opts.noResize) {
      const r = new Widget("yore-resize")
        .cls("yore-window-resize")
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
    const el = this.el as WindowElement & Record<string, unknown>;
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
    this.node.style(prop, value);
  }

  // Fires the SAME event a real yore-window dispatches on drag/resize end
  // (`yore-window-geom-changed`) so external listeners — app-mount.js's geom-
  // persistence wiring, apps that re-layout on resize (Amp's sequencer,
  // ScummVM/DOSBox/TIC-80's canvas engines via `closest(WINDOW_SEL)`) —
  // work unchanged against a WindowSurface. `opts.onGeomChanged` (a plain
  // callback) still fires too, for a caller that already held the
  // `WindowSurface` reference before this event existed.
  private notifyGeomChanged(): void {
    this.node.dispatch("yore-window-geom-changed");
    this.opts.onGeomChanged?.();
  }

  // ── Frame geometry (hosts-aware) ─────────────────────────────────────
  // Permanent html-in-canvas hosts own left/top/width/height/z-index on the
  // host canvas, not the `.yore-window` child. Route every frame write through
  // the platform window handle's `setFrame` so drag/resize/z-order keep
  // working whether or not hosts are installed — no CSSOM patching.
  override left(v: number | string): this {
    windowHandle(this.el).setFrame({ left: v });
    return this;
  }
  override top(v: number | string): this {
    windowHandle(this.el).setFrame({ top: v });
    return this;
  }
  override w(v: number | string): this {
    windowHandle(this.el).setFrame({ width: v });
    return this;
  }
  override h(v: number | string): this {
    windowHandle(this.el).setFrame({ height: v });
    return this;
  }
  override z(n: number): this {
    windowHandle(this.el).setFrame({ zIndex: n });
    return this;
  }

  // ── Public API (yore-window parity) ──────────────────────────────────

  /** Same contract as CbWindow.setKeyHandler: the caller declares its
   *  handler once, stored as a plain expando on `this.el` (NOT a class
   *  field — `js/window-manager/index.js`'s `syncActiveAppHandler` reads
   *  `lead._keyHandler` off the raw DOM element it found via
   *  `querySelectorAll(WINDOW_SEL)`, so the handler must be reachable from
   *  the element itself). Refreshes the broker stack immediately if this
   *  window is already active — same as CbWindow's
   *  `syncWindowKeyHandler(this)` call. */
  setKeyHandler(fn: (e: KeyboardEvent) => boolean | void): void {
    (this.el as WindowElement)._keyHandler = fn;
    void loadWindowManager().then((wm) => wm.syncWindowKeyHandler(this.el));
  }

  /** The shadow root on the body host. Falls back to the window's own
   *  element before mount, exactly like CbWindow.$root falls back to
   *  `this` before connect. */
  get $root(): ShadowRoot | HTMLElement {
    return this._contentRoot ?? this.el;
  }

  /** Retitle a live window — mirrors CbWindow.setTitle (updates the
   *  rendered label; the suffix span is untouched, matching the original's
   *  "preserves any .yore-title-suffix"). */
  setTitle(label: string | null | undefined): void {
    const text = label == null ? "" : String(label);
    this.el.setAttribute("label", text);
    const labelEl = this.titleLabelSpan?.el;
    if (!labelEl) return;
    // Replace only the leading text node (matching CbWindow.setTitle) so a
    // `.yore-title-suffix` child span — now nested INSIDE `.yore-title-label`,
    // same shape as yore-window.js — survives a retitle untouched.
    const first = labelEl.firstChild;
    if (first && first.nodeType === Node.TEXT_NODE) {
      first.nodeValue = text;
    } else {
      labelEl.insertBefore(document.createTextNode(text), labelEl.firstChild);
    }
  }

  /** Size the window so the body's CONTENT box is exactly w×h — same
   *  self-correcting chrome-math loop as CbWindow.setBodySize. */
  setBodySize(w: number, h: number): void {
    if (!(w > 0) || !(h > 0)) return;
    const body = this.bodyHost;
    for (let pass = 0; pass < 4; pass++) {
      const padX =
        (parseFloat(body.computedStyle("padding-left")) || 0) +
        (parseFloat(body.computedStyle("padding-right")) || 0);
      const padY =
        (parseFloat(body.computedStyle("padding-top")) || 0) +
        (parseFloat(body.computedStyle("padding-bottom")) || 0);
      const dw = w - (body.clientWidth() - padX);
      const dh = h - (body.clientHeight() - padY);
      if (Math.abs(dw) < 0.5 && Math.abs(dh) < 0.5) break;
      this.w(Math.round(this.node.offsetWidth() + dw));
      this.h(Math.round(this.node.offsetHeight() + dh));
    }
  }

  /** Set the outer height directly — the body host is a flex column, so a
   *  height:100%/flex child fills the space between chrome on its own
   *  (identical to CbWindow.applyHeight's comment). */
  applyHeight(h: number): void {
    // Mobile windows fill the screen via flex layout on the body host —
    // bypass (identical to CbWindow.applyHeight's isMobile() bypass).
    if (isMobileMode()) return;
    this.h(h);
  }

  /** Raise this window: delegates to the REAL `bringToFront` (js/window-
   *  manager/index.js) — dims every other `.active` window, fans out to
   *  this window's group members, assigns z within the right band
   *  (shadow-aware ordering for clusters), and syncs the key-handler
   *  broker stack. Identical behavior to a live `<yore-window>`'s
   *  `activate()`. `onActivate` still fires last, for any caller-side
   *  extension (3c's mount bridge doesn't currently need one). */
  activate(): void {
    this.zSettled = true;
    void loadWindowManager().then((wm) => wm.bringToFront(this.el));
    this.opts.onActivate?.(this);
  }

  /** Direct active-flag setter — for a caller (3c's WM bridge) that already
   *  did its own cross-window arbitration and just needs to paint this
   *  window's state, without re-raising its z. */
  setActive(active: boolean): void {
    this.node.toggleClass("active", active);
  }

  /** Window-shade toggle. Same visual contract as CbWindow.toggleCollapse
   *  (body height animates to 0 / natural, outer height mirrors it when the
   *  window has an explicit height) — WITHOUT the cluster-member-shifting
   *  half (shiftMembers/shiftPanelHeights/columnMembersFor), which is
   *  Phase-3b cluster-docking territory. A single (non-clustered) window
   *  collapses/expands identically to the original. */
  toggleCollapse(): void {
    const body = this.bodyHost;
    const isCollapsed = this.node.hasClass("collapsed");

    if (this.collapseHandler) {
      this.collapseHandler();
      this.collapseHandler = null;
    }

    const titlebarH = this.titlebarEl?.offsetHeight() ?? 0;
    const bordersV = this.node.offsetHeight() - this.node.clientHeight();
    const collapsedH = titlebarH + bordersV;
    const hadHeight = !!this.node.readStyle("height");

    if (isCollapsed) {
      this.node.removeClass("collapsed");
      const stored = parseFloat(this.node.getData("collapsedFromHeight") || "");
      const target = stored ? Math.max(0, stored - collapsedH) : body.scrollHeight();
      body.style("height", "0px");
      body.reflow();
      body.style("transition", "height 0.15s ease");
      body.style("height", target + "px");
      if (hadHeight) {
        this.node.style("transition", "height 0.15s ease");
        this.h(stored || collapsedH + target);
        this.node.removeData("collapsedFromHeight");
      }
      let off: () => void = () => {};
      const onEnd = (e: Event) => {
        if ((e as TransitionEvent).propertyName !== "height") return;
        body.clearStyle("height");
        body.clearStyle("transition");
        off();
        this.collapseHandler = null;
        this.node.clearStyle("transition");
      };
      off = body.on("transitionend", onEnd);
      this.collapseHandler = off;
    } else {
      const fullOuterH = this.node.offsetHeight();
      const oldH = body.offsetHeight();
      body.style("height", oldH + "px");
      body.reflow();
      this.node.addClass("collapsed");
      body.style("transition", "height 0.15s ease");
      body.style("height", "0px");
      if (hadHeight) {
        this.node.setData("collapsedFromHeight", String(fullOuterH));
        this.node.style("transition", "height 0.15s ease");
        this.h(collapsedH);
      }
      let off: () => void = () => {};
      const onEnd = (e: Event) => {
        if ((e as TransitionEvent).propertyName !== "height") return;
        body.clearStyle("transition");
        off();
        this.collapseHandler = null;
        this.node.clearStyle("transition");
      };
      off = body.on("transitionend", onEnd);
      this.collapseHandler = off;
    }
  }

  /** Delegates to the REAL `closeWindow` (js/window-actions.js) — the same
   *  function `<yore-window>`'s `yore-close` delegator calls. That function owns
   *  the unsaved-changes confirm, the `yore.window.before-close` emit, and the
   *  app's `_closeAction` override (mountWindow's `onClose` option lands
   *  there as an expando on `this.el`, exactly like a real yore-window) — none
   *  of which this class can safely reimplement locally. `opts.onClose` is a
   *  secondary convenience hook for a caller that constructs a WindowSurface
   *  directly (bypassing mountWindow) and doesn't need the full close
   *  machinery. */
  close(): void {
    void loadWindowActions().then((wa) => wa.closeWindow(this.el));
    this.opts.onClose?.();
  }
  /** Delegates to the REAL `minimizeWindow` — the FLIP-morph-into-the-
   *  taskbar-button animation (or the genie warp), not a bare class toggle.
   *  See `close()`'s doc comment for why a local reimplementation is wrong. */
  minimize(): void {
    void loadWindowActions().then((wa) => wa.minimizeWindow(this.el));
    this.opts.onMinimize?.();
  }
  /** Delegates to the REAL `toggleMaximize` — the pre-maximize rect stash +
   *  genie/instant morph, not a bare class toggle. See `close()`'s doc
   *  comment for why a local reimplementation is wrong. */
  toggleMaximize(): void {
    void loadWindowActions().then((wa) => wa.toggleMaximize(this.el));
    this.opts.onMaximize?.();
  }

  /** Right-click the maximize button → macOS-style split-screen tiling menu.
   *  Mirrors yore-window.js's `openSnapMenu` exactly (same items, same
   *  toggleMaximize/snapWindow delegation) so a WindowSurface's maximize
   *  button has the same snap affordance a real yore-window's does. */
  private openSnapMenu(buttonEl: HTMLElement): void {
    if (this.node.hasAttr("no-maximize")) return;
    const maximized = this.node.hasClass("maximized");
    const snapRegion = this.node.getData("snapRegion");
    void Promise.all([loadWindowActions(), loadMenu()]).then(([wa, menu]) => {
      const items: MenuItemSpec[] = [
        {
          label: maximized ? "Restore" : "Maximize",
          icon: "px-expand",
          current: maximized,
          action: () => wa.toggleMaximize(this.el),
        },
        { separator: true },
        ...SNAP_MENU.map((m) =>
          snapMenuItem(m, snapRegion, (region) => wa.snapWindow(this.el, region)),
        ),
      ];
      const rect = buttonEl.getBoundingClientRect();
      menu.openMenu({ x: rect.left, y: rect.bottom + 2, items });
    });
  }

  /** Append a widget's element into the body shadow root (or queue it until
   *  `mountToContent` attaches the shadow). Not part of yore-window's API —
   *  yore-window's equivalent is "author-supplied light-DOM children before
   *  connect", which has no toolkit analog (widgets compose via `.child()`
   *  after construction) — this is the seam a 3c caller / this file's own
   *  verification harness uses to put content in the window. */
  body(w: Widget): this {
    this.own(() => w.dispose());
    if (this._contentRoot) this._contentRoot.appendChild(w.el);
    else this.pendingBody.push(w.el);
    return this;
  }

  /** Append a raw DOM node (not a toolkit Widget) into the body shadow root,
   *  or queue it until `mountToContent` attaches the shadow. This is the
   *  seam the CLASSIC (non-toolkit) `mountWindow` bridge (js/app-mount.js)
   *  uses to host a legacy app's arbitrary body Node(s) — those apps predate
   *  the toolkit and hand mountWindow a raw Element/DocumentFragment, not a
   *  `Widget`. No disposal wiring (unlike `body(widget)`) since a raw node
   *  has no `.dispose()` contract; the classic app owns its own teardown. */
  appendBodyNode(node: Node): void {
    if (this._contentRoot) this._contentRoot.appendChild(node);
    else this.pendingBody.push(node);
  }

  /** Mount into `#content` (or a caller-supplied container — the
   *  verification harness, and app-mount.js's modal path, which passes the
   *  fixed-position `.yore-modal-host` div created by
   *  window-manager/dialog-host.js's `createModalHost()` so the shadow root
   *  attaches directly into its real home; no reparent-after-mount, unlike
   *  the pre-epic-#420-PR2 native-<dialog> path this replaced). Attaches the
   *  body's shadow root HERE — mirroring
   *  yore-window's connectedCallback timing, where `_appSheets` must be set
   *  on the instance before the element is inserted
   *  (`win._appSheets = sheets; document.body.appendChild(win)`).
   *  Also registers with the real window manager (js/window-manager/
   *  index.js's `registerWindow`) — see `watchForDisconnect`'s doc comment
   *  for why a plain `<div>` needs this done explicitly, unlike a real
   *  yore-window's connectedCallback. Idempotent. */
  mountToContent(container?: HTMLElement | DocumentFragment): this {
    if (this.mounted) return this;
    this.mounted = true;
    const target = container ?? document.getElementById("content") ?? document.body;
    const shadow = this.bodyHost.attachShadow();
    if (this._appSheets) shadow.adoptedStyleSheets = this._appSheets;
    this._contentRoot = shadow;
    for (const el of this.pendingBody) shadow.appendChild(el);
    this.pendingBody = [];
    target.appendChild(this.el);
    // Permanent html-in-canvas host (no-op when flag off / browser too old
    // for nested layoutsubtree). Dynamic import keeps the toolkit free of a
    // hard boot dependency on the capture module.
    void import("../../js/html-canvas.ts").then((hc) => {
      if (hc.hostsEnabled() && this.el.isConnected) hc.wrapWindow(this.el);
    });
    void loadWindowManager().then((wm) => wm.registerWindow(this.el));
    watchForDisconnect(this);
    return this;
  }

  // ── Activation (pointerdown → activate, minus cross-window arbitration) ──
  private wireActivation(): void {
    let swallowClick = false;
    this.own(
      this.node.onDelegated("pointerdown", (t) => {
        if (t.closest(".yorew-btn--close, .yorew-btn--min, .yorew-btn--collapse")) return;
        const wasInactive = !this.node.hasClass("active");
        this.activate();
        if (wasInactive && !t.closest(".yore-window-titlebar")) swallowClick = true;
      }),
    );
    // Capture phase: the swallow guard must beat the app's own click handlers.
    this.own(
      this.node.onDelegated(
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
  // Cluster docking (classic parity, ported from yore-window.js@74837b40's
  // `_wireDrag`): when this window carries a `group` attribute, a drag
  // carries the whole dock subtree live — the lead's subtree is the whole
  // cluster, a subordinate's subtree is itself + its own docked
  // descendants — and a subordinate's subtree is marked `data-detached` for
  // the duration so `reflowCluster` (elsewhere) ignores it mid-drag. On
  // drop, a detached subtree head that's now flush against another
  // (non-descendant) cluster member's edge re-docks there
  // (`findDockTarget` + `saveClusterDocks` + `reflowCluster`); otherwise it
  // stays a free-floating detached window, exactly like the classic
  // element. An ungrouped window (`this.opts.group` unset — the
  // overwhelming majority) never imports `cluster.js` or does any of this
  // work — `clusterMod` stays null and every cluster branch below is a
  // single falsy check.
  private wireDrag(): void {
    // Mobile: app windows are locked to maximized; only utility windows
    // (popover dialogs) remain draggable so they can be repositioned.
    // isMobileMode() never flips live, so a one-time skip of the wiring
    // (rather than a per-pointerdown check like yore-window.js's) is
    // equivalent.
    if (isMobileMode() && !this.opts.utility) return;
    const dragAnywhere = !!this.opts.dragAnywhere;
    const wholeWindowSource = !this.titlebarEl || dragAnywhere;
    const handle: Widget = wholeWindowSource ? this : (this.titlebarEl as Widget);
    // `.yorew-btn` = the close/minimize/collapse squares. `[data-document-title]`
    // = a document window's title pill, which is a CLICK TARGET (opens the
    // document menu, wired in app-mount.js) — starting a drag from it swallows
    // the click (draggable() preventDefaults + captures the pointer on
    // pointerdown), so the menu never opens. Excluding it here restores the
    // click while the rest of the titlebar stays a drag handle. On a
    // non-document window the plain title span carries no such marker, so it
    // keeps dragging the window as before.
    const ignoreParts = [".yorew-btn", "[data-document-title]"];
    if (wholeWindowSource) {
      ignoreParts.push(
        "textarea",
        "input",
        "button",
        "select",
        '[contenteditable=""]',
        '[contenteditable="true"]',
        ".yore-window-resize",
        "[data-no-drag]",
      );
    }
    const ignore = ignoreParts.join(", ");

    let startLeft = 0;
    let startTop = 0;
    let clamp: ((l: number, t: number) => { left: number; top: number }) | null = null;
    void loadWindowManager().then((wm) => {
      clamp = (l, t) => wm.clampToViewport(this.el, l, t);
    });

    // Only a grouped window ever needs the cluster helpers — fetched once,
    // lazily, same pattern as `clamp` above.
    let clusterMod: ClusterModule | null = null;
    if (this.opts.group) {
      void loadCluster().then((c) => {
        clusterMod = c;
      });
    }
    // Non-null only while a cluster-carrying drag is in flight; each entry
    // is a subtree member's drag-start position (raw parseFloat, mirroring
    // `startLeft`/`startTop` above).
    let clusterStarts: Array<{ el: HTMLElement; left: number; top: number }> | null = null;
    // Compiz wobble for the duration of the drag (decoration only — see the
    // `wobbleGesture` seam above).
    let wobble: { end(): void } | null = null;

    this.draggable({
      handle,
      ignore,
      // Live pref (Appearance → Snap windows to grid). Default ON.
      snap: () => (snapEnabled() ? CELL : 0),
      cursor: dragAnywhere ? "var(--cursor-grabbing)" : undefined,
      onStart: (info) => {
        wobble = wobbleGesture(this.el, { x: info.x, y: info.y });
        const origin = windowHandle(this.el).frame();
        startLeft = origin.left;
        startTop = origin.top;
        this.el.style.transition = "none";
        this.el.classList.add("dragging");
        if (dragAnywhere) document.documentElement.classList.add("yore-window-dragging");

        clusterStarts = null;
        const group = this.el.getAttribute("group");
        if (group && clusterMod) {
          const cluster = clusterMod;
          cluster.ensureDefaultDocks(group);
          const subtree = cluster.collectDockSubtree(this.el);
          // A subordinate drag detaches its whole subtree from the
          // cluster immediately — the lead never detaches (it has no
          // dock-to to detach from; it's the tree root).
          if (!this.el.hasAttribute("group-lead")) {
            for (const m of subtree) {
              if (!m.hasAttribute("group-lead")) m.dataset.detached = "1";
            }
          }
          clusterStarts = subtree.map((el) => {
            const p = windowHandle(el).frame();
            return { el, left: p.left, top: p.top };
          });
          for (const s of clusterStarts) {
            if (s.el === this.el) continue;
            s.el.style.transition = "none";
            s.el.classList.add("dragging");
          }
        }
      },
      onMove: (info) => {
        const rawL = startLeft + info.dx;
        const rawT = startTop + info.dy;
        const { left, top } = clamp ? clamp(rawL, rawT) : { left: rawL, top: rawT };
        this.left(left);
        this.top(top);
        // Carry the rest of the dock subtree by the same delta the lead
        // (or dragged subordinate) just moved — only the dragged member
        // itself is clamped to the viewport, exactly like the classic
        // element ("clamping the lead clamps the whole cluster").
        if (clusterStarts) {
          const dLeft = left - startLeft;
          const dTop = top - startTop;
          for (const s of clusterStarts) {
            if (s.el === this.el) continue;
            windowHandle(s.el).setFrame({ left: s.left + dLeft, top: s.top + dTop });
          }
        }
      },
      onEnd: () => {
        this.el.style.transition = "";
        this.el.classList.remove("dragging");
        this.el.classList.add("settling");
        if (dragAnywhere) document.documentElement.classList.remove("yore-window-dragging");
        // Snap fully onto the grid on release (yore-window resets its
        // transform-overlay to 0 here; we instead resolve the position
        // itself to the pure snapped value — see the class doc comment).
        // When snap-to-grid is off, leave the free-dragged position alone.
        const cur = windowHandle(this.el).frame();
        const doSnap = snapEnabled();
        const snappedL = doSnap ? snapToCell(cur.left, CELL) : cur.left;
        const snappedT = doSnap ? snapToCell(cur.top, CELL) : cur.top;
        if (doSnap) {
          this.left(snappedL);
          this.top(snappedT);
        }
        setTimeout(() => this.el.classList.remove("settling"), SETTLE_MS);
        this.el.classList.remove("snapped");
        delete this.el.dataset.snapRegion;

        if (clusterStarts) {
          const starts = clusterStarts;
          clusterStarts = null;
          // Carry the release snap too: onMove moved the subtree by the RAW
          // drag delta, so the head's snap-to-grid just above would otherwise
          // leave every carried member offset by the snap remainder (up to
          // half a cell per axis) — the cluster visibly un-docks: a wallpaper
          // gap under the lead, the right-docked panel overlapped/shifted.
          const snapDx = snappedL - cur.left;
          const snapDy = snappedT - cur.top;
          for (const s of starts) {
            if (s.el === this.el) continue;
            if (doSnap && (snapDx || snapDy)) {
              const p = windowHandle(s.el).frame();
              windowHandle(s.el).setFrame({ left: p.left + snapDx, top: p.top + snapDy });
            }
            s.el.style.transition = "";
            s.el.classList.remove("dragging");
            s.el.classList.add("settling");
            setTimeout(() => s.el.classList.remove("settling"), SETTLE_MS);
          }
          // Re-attach: ask the dock-finder which existing cluster member
          // edge the dropped head landed flush against. On a hit, dock
          // the head only — its descendants keep pointing at it, so the
          // whole subtree slots back in on the next reflowCluster.
          const group = this.el.getAttribute("group");
          if (this.el.dataset.detached && group && clusterMod) {
            const cluster = clusterMod;
            const hit = cluster.findDockTarget(this.el);
            if (hit) {
              this.el.dataset.dockTo = hit.target.getAttribute("name") ?? "";
              this.el.dataset.dockSide = hit.side;
              for (const s of starts) delete s.el.dataset.detached;
              cluster.reflowCluster(group);
              cluster.saveClusterDocks(group);
            }
          }
          for (const s of starts) {
            if (s.el === this.el) continue;
            s.el.classList.remove("snapped");
            delete s.el.dataset.snapRegion;
            s.el.dispatchEvent(new CustomEvent("yore-window-geom-changed"));
          }
        }
        this.notifyGeomChanged();
        // Released: the springs settle onto the snapped position (the snap
        // above is itself a small jump, so it gets its own little wobble).
        wobble?.end();
        wobble = null;
      },
    });
  }

  // ── Resize ── (same Widget.draggable() + drag-math reuse as drag)
  private wireResize(handleWidget: Widget): void {
    // Mobile: app windows are locked to maximized — no manual resize.
    // Utility windows keep their handle so popover dialogs can grow.
    if (isMobileMode() && !this.opts.utility) return;
    let startW = 0;
    let startH = 0;
    let minW = 220;
    let minH = 60;
    let aspect: { r: number; chromeW: number; chromeH: number } | null = null;
    const yOnly = !!this.opts.resizeY;
    // A resize wobbles too (Compiz does), but pinned at the ORIGIN corner —
    // that's the one the user isn't moving; the dragged corner stretches.
    let wobble: { end(): void } | null = null;

    handleWidget.draggable({
      axis: yOnly ? "y" : "both",
      snap: () => (snapEnabled() ? CELL : 0),
      onStart: () => {
        wobble = wobbleGesture(this.el, null);
        startW = this.node.offsetWidth();
        startH = this.node.offsetHeight();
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
              chromeW: startW - this.bodyHost.offsetWidth(),
              chromeH: startH - this.bodyHost.offsetHeight(),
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
          this.bodyHost.style("height", h - th + "px");
        } else {
          this.applyHeight(h);
        }
      },
      onEnd: () => {
        this.node.addClass("settling");
        this.node.removeClass("snapped");
        this.node.removeData("snapRegion");
        setTimeout(() => this.node.removeClass("settling"), SETTLE_MS);
        this.notifyGeomChanged();
        wobble?.end();
        wobble = null;
      },
    });
  }

  // Same measurement technique as yore-window's measureContentMin: briefly
  // swap to min-content, read, restore — synchronous, no intermediate paint.
  private measureContentMin(): { w: number; h: number } {
    const body = this.bodyHost;
    const prev = {
      bodyW: body.readStyle("width"),
      bodyH: body.readStyle("height"),
      winW: this.node.readStyle("width"),
      winH: this.node.readStyle("height"),
    };
    body.style("width", "min-content");
    body.style("height", "min-content");
    this.node.style("width", "min-content");
    this.node.style("height", "min-content");
    const w = this.node.offsetWidth();
    const h = this.node.offsetHeight();
    body.style("width", prev.bodyW);
    body.style("height", prev.bodyH);
    this.node.style("width", prev.winW);
    this.node.style("height", prev.winH);
    return { w, h };
  }
}

export type { ClickInfo };
