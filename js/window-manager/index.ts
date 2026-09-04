// Window manager. Owns everything cross-window:
//   - z-index assignment (named layers + nextWindowZ for the window layer)
//   - struts + workingArea (chrome elements reserve screen edges)
//   - focus / activation stack + key-handler stack bridge
//   - geometry: initial layout, clampToViewport, viewport-resize listener
//
// Per-window DOM behavior (drag, resize, collapse) stays in
// yore-window.js — that's element-bound gesture handling. The WM owns the
// stateful, cross-window concerns.
//
// Lifecycle operations (close, minimize, maximize, restore, show, hide) and
// the FLIP animation live in ./animation.js — added when the taskbar lands.

import { CELL } from "../state.ts";
import { pushHandler } from "../keyboard.ts";
import { emit as busEmit } from "../bus.ts";
import { snapEnabled } from "../window-snap-prefs.ts";
import { isMobile } from "../mobile.ts";
import { WINDOW_SEL, type WindowEl } from "./window-el.ts";
import { WindowHandle, windowHandle, type WindowKeySample } from "../../sdk/platform/window.ts";
import { clearWindowPolicyState } from "./window-policy-state.ts";
// Type-only: the frame widget's intent/gesture surface. The runtime object
// arrives as `bindWindowFrame`'s parameter — no runtime edge into sdk/gui.
import type { Window } from "../../sdk/gui/toolkit.ts";
import type * as WobblyModule from "../window-effects/wobbly.ts";

function frameElement(win: WindowEl | WindowHandle): WindowEl {
  return (win instanceof WindowHandle ? win.node() : win) as WindowEl;
}

// Bus topic for window register/unregister/class-change events.
// Subscribers re-derive state from listWindows() / classList.
export const TOPIC_WINDOWS_CHANGED = "yore.windows.changed";

// ── Z-index layers ─────────────────────────────────────────────────────
// Single source of truth, mirrored as CSS vars in tokens.css. Adding a
// new layer is one constant here + one --z-* in tokens.css.

export const Z = Object.freeze({
  background: 0, // canvas-grid
  desktop: 10, // yore-desktop, desktop icons
  sticky: 50, // yore-window[sticky] stack — own counter, capped <100
  windowBase: 100, // yore-window stack — auto-incremented from here
  alwaysOnTop: 700, // yore-window[always-on-top] stack — capped <modal
  modal: 800, // start menu, context menus, toasts
  taskbar: 1000, // taskbar Surface — always above everything below
  vignette: 1800, // #vignette overlay
  // Boot curtain (js/boot-session.js) is a hardcoded 100000 — above every
  // normal window/taskbar/vignette, below dialogs (a Log On panel painting
  // over its own curtain). dialog is a distinct band (not DOM-order
  // reliance) for the toolkit modal host (js/window-manager/dialog-host.js's
  // hostModal, epic #420 dialogs PR2 — replaced native <dialog> top-layer
  // stacking). saver/lock deliberately sit ABOVE dialog: a screensaver/lock
  // takeover always covers an open dialog, same as it always covered
  // everything else.
  dialog: 100500,
  saver: 100600, // #saver-backdrop + saver visual takeover
  lock: 100700, // saver lock prompt
});

let nextWin = Z.windowBase;
export function nextWindowZ() {
  nextWin++;
  // ~600 slots before colliding with the always-on-top band. Wraps
  // defensively so a runaway focus loop can't push a normal window into
  // a higher z-class.
  if (nextWin >= Z.alwaysOnTop) nextWin = Z.windowBase;
  return nextWin;
}

// Sticky windows raise relative to each other but never above the normal
// window band. The counter wraps inside [sticky, windowBase) so an
// endless stack of focus events can't push a sticky into the real window
// layer where it would visually escape its z-class.
let nextSticky = Z.sticky;
export function nextStickyZ() {
  nextSticky++;
  if (nextSticky >= Z.windowBase) nextSticky = Z.sticky + 1;
  return nextSticky;
}

// Always-on-top windows raise relative to each other but stay above every
// normal window and below modals/taskbar. Same wrap-in-band pattern as
// sticky so the band can never escape into the modal layer.
let nextAlwaysOnTop = Z.alwaysOnTop;
export function nextAlwaysOnTopZ() {
  nextAlwaysOnTop++;
  if (nextAlwaysOnTop >= Z.modal) nextAlwaysOnTop = Z.alwaysOnTop + 1;
  return nextAlwaysOnTop;
}

// reflowCluster lives in yore-window.js but layout() needs to call it
// after positioning a cluster's lead. yore-window.js registers the function
// here at module load — keeps the dependency one-way (yore-window already
// imports from window-manager) without a circular static import.
let _reflowCluster: ((groupName: string) => void) | null = null;
export function registerReflowCluster(fn: (groupName: string) => void) {
  _reflowCluster = fn;
}
export function reflowCluster(group: string) {
  _reflowCluster?.(group);
}

// ── Struts / working area ──────────────────────────────────────────────
// Chrome elements (taskbar, future menubar/sidebar) register the edges
// they occupy. workingArea() returns the rect windows are allowed in.
// Layout, clamp, and maximize all read from this — no hard-coded
// TASKBAR_H constants anywhere.

type Strut = { edge: string; size: number | (() => number) };
const struts = new Set<Strut>();

export function reserveStrut({ edge, size }: Strut) {
  const strut = { edge, size };
  struts.add(strut);
  onChrome();
  return () => {
    struts.delete(strut);
    onChrome();
  };
}

export function workingArea() {
  let top = 0,
    left = 0;
  let right = window.innerWidth,
    bottom = window.innerHeight;
  for (const s of struts) {
    const px = typeof s.size === "function" ? s.size() : s.size;
    if (s.edge === "top") top += px;
    if (s.edge === "bottom") bottom -= px;
    if (s.edge === "left") left += px;
    if (s.edge === "right") right -= px;
  }
  return { top, left, right, bottom, width: right - left, height: bottom - top };
}

// Half/quarter tiling regions for the maximize-button split-screen menu.
// Each returns a rect within the working area. Snapped windows store their
// region on the window handle (snapRegion) so reapplyMaximized can re-tile them when the
// working area changes (viewport resize / strut add-remove).
export const SNAP_REGIONS = [
  "left",
  "right",
  "top",
  "bottom",
  "top-left",
  "top-right",
  "bottom-left",
  "bottom-right",
];

export function snapRectFor(region: string, wa = workingArea()) {
  const halfW = wa.width / 2;
  const halfH = wa.height / 2;
  const midX = wa.left + halfW;
  const midY = wa.top + halfH;
  switch (region) {
    case "left":
      return { left: wa.left, top: wa.top, width: halfW, height: wa.height };
    case "right":
      return { left: midX, top: wa.top, width: halfW, height: wa.height };
    case "top":
      return { left: wa.left, top: wa.top, width: wa.width, height: halfH };
    case "bottom":
      return { left: wa.left, top: midY, width: wa.width, height: halfH };
    case "top-left":
      return { left: wa.left, top: wa.top, width: halfW, height: halfH };
    case "top-right":
      return { left: midX, top: wa.top, width: halfW, height: halfH };
    case "bottom-left":
      return { left: wa.left, top: midY, width: halfW, height: halfH };
    case "bottom-right":
      return { left: midX, top: midY, width: halfW, height: halfH };
    default:
      return null;
  }
}

// Chrome change (strut added/removed) re-clamps + re-applies maximized
// rects. Window viewport-resize is handled by the same path.
function onChrome() {
  clampAllWindows();
  reapplyMaximized();
}

// ── Window registry ────────────────────────────────────────────────────
// Source of truth for "which windows currently exist". yore-window's
// connectedCallback registers; disconnectedCallback unregisters. The
// taskbar's task-button strip subscribes via yore.windows.changed — it does NOT
// query the DOM directly. State derived per window: { visible, minimized,
// active, lead?, group?, title }. Listeners fire on register/unregister
// and on any classList change that affects visibility/activation
// (mutation-observed on each registered element).

const windows = new Set<WindowEl>();

export function registerWindow(winOrHandle: WindowEl | WindowHandle) {
  const win = frameElement(winOrHandle);
  if (windows.has(win)) return;
  windows.add(win);
  observeWindowState(win);
  emitChange();
}

export function unregisterWindow(winOrHandle: WindowEl | WindowHandle) {
  const win = frameElement(winOrHandle);
  if (!windows.has(win)) return;
  windows.delete(win);
  stopObservingWindowState(win);
  clearWindowPolicyState(windowHandle(win));
  emitChange();
}

// Snapshot of currently-registered windows. Taskbar re-derives state
// (visible / active / minimized) from classList per call. Chrome-only —
// programs should use `listWindowHandles()`.
export function listWindows() {
  return [...windows];
}

/** Interned handles for every registered window. Program-facing. */
export function listWindowHandles(): WindowHandle[] {
  return [...windows].map((w) => windowHandle(w));
}

function emitChange() {
  busEmit(TOPIC_WINDOWS_CHANGED);
}

// MutationObserver per registered window watches for class changes that
// affect what the taskbar shows (`minimized`, `active`, `maximized`).
// Single shared observer is simpler but a per-window observer with a
// shared callback is cheap too and survives observer churn cleanly.
const observers = new WeakMap<WindowEl, MutationObserver>();
function observeWindowState(win: WindowEl) {
  const obs = new MutationObserver(emitChange);
  // Watch class (active/minimized/maximized), data-closed (set by
  // window-actions.closeWindow), and title/label (apps like Notes mutate
  // these when the underlying doc changes — the taskbar label has to
  // follow).
  obs.observe(win, {
    attributes: true,
    attributeFilter: ["class", "data-closed", "title", "label"],
  });
  observers.set(win, obs);
}
function stopObservingWindowState(win: WindowEl) {
  const obs = observers.get(win);
  if (obs) {
    obs.disconnect();
    observers.delete(win);
  }
}

// ── Focus / activation stack ───────────────────────────────────────────

let activeStack: WindowEl[] = [];

// Reveal hook — registered by js/virtual-desktops.js. When a window that lives
// on another virtual desktop is explicitly activated (app re-launch, taskbar,
// etc.), this switches to that desktop. Kept as a hook so window-manager
// doesn't depend on the virtual-desktops module. Only consulted for windows
// flagged `.yore-ws-hidden` (i.e. parked on a non-current desktop), so ordinary
// same-desktop focus changes never touch it.
let revealHook: ((win: WindowEl) => boolean | void) | null = null;
export function setWindowRevealHook(fn: (win: WindowEl) => boolean | void) {
  revealHook = fn;
}

// Drop-shadow offset in px — keep in sync with yore-window's box-shadow.
const SHADOW_PX = 2;

// Does `a`'s drop shadow fall onto `b`? The shadow is `a`'s box shifted
// by (SHADOW_PX, SHADOW_PX); only the strip sticking out past a's right /
// bottom edge is visible over a neighbour. True ⇒ a must render below b.
function shadowFallsOn(a: HTMLElement, b: HTMLElement) {
  // Use viewport boxes — hosted windows are position:static inside their
  // host, so offsetLeft/Top are 0 and useless for cluster shadow order.
  const ar = a.getBoundingClientRect();
  const br = b.getBoundingClientRect();
  const aR = ar.right;
  const aB = ar.bottom;
  const bL = br.left;
  const bT = br.top;
  const bR = br.right;
  const bB = br.bottom;
  const S = SHADOW_PX;
  // Right strip: [aR, aR+S] × [aT+S, aB+S]
  const rightHit = bL < aR + S && bR > aR && bT < aB + S && bB > ar.top + S;
  // Bottom strip: [aL+S, aR+S] × [aB, aB+S]
  const bottomHit = bL < aR + S && bR > ar.left + S && bT < aB + S && bB > aB;
  return rightHit || bottomHit;
}

// Topologically sort cluster members so a window whose shadow lands on
// another is ordered before (= painted below) it. `members` is assumed
// pre-sorted by a stable tie-break (left+top); Kahn's algorithm preserves
// that order among independent nodes. Falls back to input order if a cycle
// appears (tiled cluster windows don't overlap, so it shouldn't).
function orderByShadowDependency(members: WindowEl[]) {
  if (members.length < 2) return members;
  const indeg = new Map(members.map((m) => [m, 0]));
  const edges = new Map<WindowEl, WindowEl[]>(members.map((m) => [m, []]));
  for (const a of members) {
    for (const b of members) {
      if (a !== b && shadowFallsOn(a, b)) {
        edges.get(a)?.push(b);
        indeg.set(b, (indeg.get(b) ?? 0) + 1);
      }
    }
  }
  const ready = members.filter((m) => indeg.get(m) === 0);
  const out: WindowEl[] = [];
  for (let m = ready.shift(); m; m = ready.shift()) {
    out.push(m);
    for (const b of edges.get(m) ?? []) {
      const remaining = (indeg.get(b) ?? 0) - 1;
      indeg.set(b, remaining);
      if (remaining === 0) ready.push(b);
    }
  }
  return out.length === members.length ? out : members;
}

// ── Owner relation (Win32 owner / X11 transient-for) ──────────────────
//
// An owned window always stacks directly above its owner: a modal dialog
// must not disappear behind the window it is disabling, and raising either
// one brings the whole family forward with the dialog on top. This is the
// missing third relation next to `group` (docked cluster) and the z-bands
// (sticky / always-on-top) — those model "these windows move together" and
// "this class of window floats", neither of which expresses "B belongs to A".
//
// Kept in a WeakMap rather than a DOM attribute: the relation is between two
// live elements, so there's no id to mint, and a closed window drops out of
// the map on its own.
//
// First consumer is the Wine rootless compositor (a guest's dialogs and
// popups own-stack over their guest parent — js/apps/wine/rootless-host.ts),
// but nothing here knows about Wine; any app that opens a secondary window
// which must float above its parent can use it.
const windowOwners = new WeakMap<WindowEl, WindowEl>();

/** Declare `win` owned by `owner` — it stacks directly above it. */
export function setWindowOwner(winEl: unknown, ownerEl: unknown) {
  const win = winEl as WindowEl;
  const owner = ownerEl as WindowEl;
  if (!win || !owner || win === owner) return;
  // An owner cycle would make the raise walk below spin; refuse to close one.
  for (let a: WindowEl | undefined = owner; a; a = windowOwners.get(a)) {
    if (a === win) return;
  }
  windowOwners.set(win, owner);
}

/** Drop the relation — the owner went away, or Win32 dropped ownership. */
export function clearWindowOwner(winEl: unknown) {
  windowOwners.delete(winEl as WindowEl);
}

/**
 * The live owner chain above `win`, outermost first — these are raised
 * BELOW it so clicking a dialog carries its owner forward too.
 */
function ownerChain(win: WindowEl): WindowEl[] {
  const chain: WindowEl[] = [];
  for (let up = windowOwners.get(win); up; up = windowOwners.get(up)) {
    if (chain.includes(up) || !document.body.contains(up)) break;
    chain.unshift(up);
  }
  return chain;
}

/**
 * Every live window owned by `win`, directly or transitively, ordered
 * owner-before-owned so a caller assigning increasing z-indices lands each
 * one above the window it belongs to.
 */
function ownedDescendants(win: WindowEl): WindowEl[] {
  const out: WindowEl[] = [];
  const all = [...document.querySelectorAll<WindowEl>(WINDOW_SEL)];
  let frontier = [win];
  while (frontier.length) {
    const next: WindowEl[] = [];
    for (const candidate of all) {
      if (out.includes(candidate) || candidate === win) continue;
      const owner = windowOwners.get(candidate);
      if (owner && frontier.includes(owner)) {
        out.push(candidate);
        next.push(candidate);
      }
    }
    frontier = next;
  }
  return out;
}

export function bringToFront(winEl: unknown) {
  // Callers hand in anything window-shaped (querySelector Elements, apps'
  // structural window views) — the runtime contract is "a .yore-window div".
  const win = frameElement(winEl as WindowEl | WindowHandle);
  // If this window is parked on another virtual desktop, switch there first.
  // We still fall through to mark it active so it's focused on arrival.
  if (revealHook && win.classList.contains("yore-ws-hidden")) revealHook(win);

  // Group windows share focus: clicking any member raises the whole group
  // and marks them all .active so the active styling reads as one cluster.
  const group = win.getAttribute("group");
  const groupMembers = group
    ? [...document.querySelectorAll<WindowEl>(`${WINDOW_SEL}[group="${group}"]`)]
    : [win];

  // Idempotent class ops: the underlying `set attribute value` step runs
  // unconditionally per the DOM spec, so classList.add/remove on a value
  // that's already in the right state still fires our MutationObserver
  // and emits cb.windows.changed. Skip the ones that wouldn't change
  // anything so repeat-clicks on the same window are silent.
  document.querySelectorAll<WindowEl>(`${WINDOW_SEL}.active`).forEach((w) => {
    if (!groupMembers.includes(w)) w.classList.remove("active");
  });

  // Assign sequential z-indices within the group so any group click brings
  // them all up above other apps. Two stacking policies:
  //
  //   • Default (Amp cluster panels): honour drop shadows — box-shadows fall
  //     down and to the right, so whenever member A's shadow strip lands on
  //     member B, A must paint BELOW B. Topological sort on the shadow-
  //     overlap graph; tie-break by left+top.
  //   • `[independent-stack]` (Executor Mac windows): the group still rises
  //     as one taskbar cluster, but the clicked window goes on TOP of its
  //     siblings — same click-to-raise as an ungrouped window. Without this,
  //     shadow/position order freezes sibling z so clicking a buried Mac
  //     window never brings it forward.
  const independent = groupMembers.some((m) => m.hasAttribute("independent-stack"));
  let ordered: WindowEl[];
  if (independent) {
    const others = groupMembers.filter((m) => m !== win);
    others.sort(
      (a, b) =>
        (parseInt(windowHandle(a).frameStyle().zIndex) || 0) -
        (parseInt(windowHandle(b).frameStyle().zIndex) || 0),
    );
    ordered = [...others, win];
  } else {
    groupMembers.sort((a, b) => {
      const pa = windowHandle(a).frame();
      const pb = windowHandle(b).frame();
      return pa.left + pa.top - (pb.left + pb.top);
    });
    ordered = orderByShadowDependency(groupMembers);
  }
  // Owner relation: whatever owns this window is raised just below it, and
  // whatever it owns is raised just above — so a modal dialog can never end
  // up behind the window it disables, whichever of the two was clicked. Only
  // `ordered` (the clicked window's own group) takes focus/.active; the rest
  // of the family just gets its z reassigned so the stack stays coherent.
  const raiseUnder = ownerChain(win).filter((w) => !ordered.includes(w));
  const raiseOver = ownedDescendants(win).filter((w) => !ordered.includes(w));
  for (const m of [...raiseUnder, ...ordered, ...raiseOver]) {
    windowHandle(m).setFrame({
      zIndex: m.hasAttribute("sticky")
        ? nextStickyZ()
        : m.hasAttribute("always-on-top")
          ? nextAlwaysOnTopZ()
          : nextWindowZ(),
    });
    if (!ordered.includes(m)) continue;
    if (!m.classList.contains("active")) m.classList.add("active");
    // Activating a window dismisses any pending attention pulse — by
    // definition the user is now looking at it.
    if (m.hasAttribute("attention")) m.removeAttribute("attention");
    activeStack = activeStack.filter((w) => w !== m);
    activeStack.push(m);
  }
  syncActiveAppHandler(win);
}

export function focusPrevious() {
  // Stickies live in their own z-band behind the window layer and aren't
  // meant to be "the active window" — skip them when looking for the next
  // window to focus after a close/hide/minimize.
  for (let i = activeStack.length - 1; i >= 0; i--) {
    const w = activeStack[i];
    if (w.hasAttribute("sticky")) continue;
    // Skip windows parked on another virtual desktop — focusing one would
    // yank the user across desktops just for closing a window here.
    if (w.classList.contains("yore-ws-hidden")) continue;
    if (!w.classList.contains("minimized") && document.body.contains(w)) {
      bringToFront(w);
      return;
    }
  }
  const visible = [
    ...document.querySelectorAll<WindowEl>(
      `${WINDOW_SEL}:not(.minimized):not([sticky]):not(.yore-ws-hidden)`,
    ),
  ];
  if (visible.length) {
    visible.sort(
      (a, b) =>
        (parseInt(windowHandle(b).frameStyle().zIndex) || 0) -
        (parseInt(windowHandle(a).frameStyle().zIndex) || 0),
    );
    bringToFront(visible[0]);
  }
}

export function removeFromActiveStack(win: WindowEl) {
  activeStack = activeStack.filter((w) => w !== win);
  clearAppHandlerIf(win);
}

// The window a new dialog should attach to as a sheet — the most-recently
// activated, still-connected, non-minimized window. Returns null when none
// qualifies (empty desktop), in which case the dialog falls back to a
// full-screen modal. Stickies are skipped: they're a background z-band, not
// a "current window" a sheet should hang off of.
export function activeWindow() {
  for (let i = activeStack.length - 1; i >= 0; i--) {
    const w = activeStack[i];
    if (!document.body.contains(w)) continue;
    if (w.hasAttribute("sticky")) continue;
    if (w.classList.contains("minimized")) continue;
    return w;
  }
  return null;
}

/** Interned handle for the frontmost non-minimized window. Program-facing. */
export function activeWindowHandle(): WindowHandle | null {
  const w = activeWindow();
  return w ? windowHandle(w) : null;
}

// The `group` attribute of the window currently carrying the `.active` CSS
// class (regardless of activeStack membership), or null when no window is
// active or the active window is ungrouped. Lets a per-instance chrome band
// (Executor's rootless menubar strip) gate its own visibility on "is one of
// MY windows active" without a DOM-free caller ever querying
// `.yore-window.active` itself. Deliberately NOT activeWindow() above: a
// desktop click strips `.active` from every window without touching
// activeStack (see the desktop-click handler below), so activeStack can
// still name a group after the desktop deactivates it — reading the class
// directly reproduces the original `document.querySelector('.yore-window.active')`
// read exactly.
export function activeWindowGroup(): string | null {
  const w = document.querySelector(`${WINDOW_SEL}.active`);
  return w ? w.getAttribute("group") : null;
}

// The most-recently-active (focus order) still-connected window of one app.
// Scoped to `app` and — unlike activeWindow() — includes MINIMIZED windows, so
// a script driving e.g. Calc targets the window the user last focused even if
// it's currently minimized (the dispatcher restores + raises it after the
// verb — issue #440). Minimizing removes a window from the activeStack, so
// the focus-order walk alone misses an all-minimized app; fall back to the
// registered-window set (skipping hidden dataset.closed windows), preferring
// a visible window over a minimized one. Returns null when the app has no
// live window.
export function frontmostWindow(app: string): WindowHandle | null {
  for (let i = activeStack.length - 1; i >= 0; i--) {
    const w = activeStack[i];
    if (document.body.contains(w) && w.getAttribute("app") === app) return windowHandle(w);
  }
  let lastAny: WindowEl | null = null;
  let lastVisible: WindowEl | null = null;
  for (const w of windows) {
    if (!document.body.contains(w) || w.getAttribute("app") !== app) continue;
    if (w.dataset.closed) continue;
    lastAny = w;
    if (!w.classList.contains("minimized")) lastVisible = w;
  }
  const found = lastVisible || lastAny;
  return found ? windowHandle(found) : null;
}

// Back-compat alias used by the dock animation + various apps.
export { bringToFront as activateWindow };

// ── Key handler stack bridge ───────────────────────────────────────────
// Exactly one app-tier handler is on the broker stack at any time —
// belonging to the currently-active yore-window (or its group lead). The
// activation path pushes; minimize / removal pops. Apps set their handler
// via win.setKeyHandler(fn) once; they never have to touch the broker or
// check "am I visible / active" themselves.

let activeAppHandler: { win: WindowEl; unregister: () => void } | null = null;

function syncActiveAppHandler(win: WindowEl) {
  // Group windows share focus — the group lead owns the handler so a click
  // on a subordinate (e.g. Amp's Viz pane) still routes keys to the
  // lead's handler.
  const group = win && win.getAttribute && win.getAttribute("group");
  const lead = group
    ? document.querySelector<WindowEl>(`${WINDOW_SEL}[group="${group}"][group-lead]`) || win
    : win;
  if (activeAppHandler && activeAppHandler.win === lead) return;
  if (activeAppHandler) {
    activeAppHandler.unregister();
    activeAppHandler = null;
  }
  const fn = lead ? windowHandle(lead).keyHandler() : null;
  if (typeof fn === "function") {
    const nativeAdapter = (event: KeyboardEvent) => {
      const target = event.composedPath()[0];
      const inText =
        target instanceof HTMLElement &&
        (target.matches("input, textarea, select") || target.isContentEditable);
      const inLocalControl = event
        .composedPath()
        .some(
          (candidate) =>
            candidate instanceof Element && candidate.hasAttribute("data-yore-local-keys"),
        );
      return fn({
        key: event.key,
        ctrl: event.ctrlKey,
        meta: event.metaKey,
        alt: event.altKey,
        shift: event.shiftKey,
        inText,
        inLocalControl,
        preventDefault: () => event.preventDefault(),
      } satisfies WindowKeySample);
    };
    activeAppHandler = {
      win: lead,
      unregister: pushHandler("app:" + (lead.getAttribute("name") || "window"), nativeAdapter),
    };
  }
}

function clearAppHandlerIf(win: WindowEl) {
  if (activeAppHandler && activeAppHandler.win === win) {
    activeAppHandler.unregister();
    activeAppHandler = null;
  }
}

// Called by the minimize/hide/close path: if `win` (or any window in its
// group) owns the live handler, drop it. Without this hook, hiding the last
// visible window would leave its keyHandler on the stack — the user could
// still trigger app-key actions with no window on screen.
export function notifyWindowDeactivated(win: WindowEl) {
  if (!activeAppHandler) return;
  const lead = activeAppHandler.win;
  const group = lead && lead.getAttribute && lead.getAttribute("group");
  if (lead === win) clearAppHandlerIf(lead);
  else if (group && win.getAttribute && win.getAttribute("group") === group) {
    if (lead.classList.contains("minimized")) clearAppHandlerIf(lead);
  }
}

// Called by yore-window.setKeyHandler after the handler is stored on the
// element. Refreshes the broker stack if this window is currently active.
export function syncWindowKeyHandler(winOrHandle: WindowEl | WindowHandle) {
  const win = frameElement(winOrHandle);
  if (win.classList.contains("active")) syncActiveAppHandler(win);
}

// ── Geometry: clamp ────────────────────────────────────────────────────
// Minimum titlebar slice that must remain inside the working area so the
// user can always grab the window back. ~50px horizontally fits the
// close/min/max cluster (or the lone collapse button on the other side);
// ~14px vertically covers the 11px centered glyphs. Top edge stays
// hard-pinned at wa.top so the titlebar never hides above the menubar.
const MIN_TITLEBAR_VIS_X = 50;
const MIN_TITLEBAR_VIS_Y = 14;

export function clampToViewport(win: HTMLElement | WindowHandle, left: number, top: number) {
  const winW = win instanceof WindowHandle ? win.offsetSize().width || 200 : win.offsetWidth || 200;
  const wa = workingArea();
  const minL = wa.left - (winW - MIN_TITLEBAR_VIS_X);
  const maxL = wa.right - MIN_TITLEBAR_VIS_X;
  const minT = wa.top;
  const maxT = wa.bottom - MIN_TITLEBAR_VIS_Y;
  return {
    left: Math.max(minL, Math.min(maxL, left)),
    top: Math.max(minT, Math.min(maxT, top)),
  };
}

// On a viewport/chrome change (browser resize, taskbar strut change), pull
// every floating window back FULLY onto the working area so a shrinking
// screen can't strand a window's body off the bottom/right. This is stronger
// than the drag-time clampToViewport, which deliberately lets you shove a
// window mostly off-screen as long as a sliver of titlebar stays grabbable —
// appropriate when the user is dragging, wrong for a resize they didn't
// initiate. A window larger than the working area pins to the top-left corner
// (titlebar reachable) and overflows off the far edges, which is unavoidable.
function clampAllWindows() {
  const wa = workingArea();
  for (const win of document.querySelectorAll<WindowEl>(`${WINDOW_SEL}:not(.minimized)`)) {
    if (win.classList.contains("maximized") || win.classList.contains("snapped")) continue;
    const { left: L, top: T, width: winW, height: winH } = windowHandle(win).frame();
    if (!Number.isFinite(L) || !Number.isFinite(T)) continue;
    const maxL = Math.max(wa.left, wa.right - (winW || 200));
    const maxT = Math.max(wa.top, wa.bottom - (winH || 100));
    const left = Math.max(wa.left, Math.min(maxL, L));
    const top = Math.max(wa.top, Math.min(maxT, T));
    if (left !== L || top !== T) windowHandle(win).setFrame({ left, top });
  }
}

function reapplyMaximized() {
  const wa = workingArea();
  for (const win of document.querySelectorAll<WindowEl>(
    `${WINDOW_SEL}.maximized:not(.minimized)`,
  )) {
    windowHandle(win).setFrame({
      left: wa.left,
      top: wa.top,
      width: wa.width,
      height: wa.height,
    });
    if (!isMobile()) windowHandle(win).applyHeight(wa.height);
  }
  for (const win of document.querySelectorAll<WindowEl>(`${WINDOW_SEL}.snapped:not(.minimized)`)) {
    const r = snapRectFor(windowHandle(win).snapRegion() || "", wa);
    if (!r) continue;
    windowHandle(win).setFrame({
      left: r.left,
      top: r.top,
      width: r.width,
      height: r.height,
    });
    if (!isMobile()) windowHandle(win).applyHeight(r.height);
  }
}

window.addEventListener("resize", () => {
  clampAllWindows();
  reapplyMaximized();
});

// ── Frame policy binding (#627 / #874 W2) ──────────────────────────────
// `sdk/gui/window-surface.ts` is pure mechanics: its buttons/gestures emit
// intents and value events, and the policies its gestures consult are
// injected. This is the WM's half of that binding, called by app-mount's
// `doMountWindow` for every window right after mount (js/window-actions.ts
// binds the button intents; cluster.ts binds the drag carry for grouped
// windows). Everything here used to be a lazy upward import inside the
// frame itself.

// Compiz wobble decoration on drag/resize gestures. Fire-and-forget and
// lazily fetched on the FIRST gesture (a session that never drags a window
// never loads the shader code — same posture the frame's own lazy seam had);
// the first drag may start a frame or two into the gesture. `beginWobble`
// self-gates (hosts off / effect disabled / window unwrapped → null) and the
// window's real geometry is never touched by the effect.
let wobblyMod: typeof WobblyModule | null = null;
let wobblyLoad: Promise<void> | null = null;
function wobbleGesture(win: WindowHandle, grab: { x: number; y: number } | null) {
  const node = win.node();
  let handle: { release(): void } | null = null;
  let ended = false;
  if (wobblyMod) {
    handle = wobblyMod.beginWobble(node, grab);
  } else {
    wobblyLoad ??= import("../window-effects/wobbly.ts").then(
      (m) => {
        wobblyMod = m;
      },
      () => {
        /* decoration — a failed load must not break dragging */
      },
    );
    void wobblyLoad.then(() => {
      if (!ended && wobblyMod) handle = wobblyMod.beginWobble(node, grab);
    });
  }
  return {
    end() {
      ended = true;
      handle?.release();
    },
  };
}

/**
 * Bind the WM's policy onto a freshly-mounted window frame: the real
 * monotonic z slot, registry membership (+ unregister on removal — the
 * taskbar's entire source of truth), activation → `bringToFront`, the
 * key-handler broker sync, the drag-time viewport clamp, the live
 * snap-to-grid pref, and the wobble decoration. Call LAST among the mount
 * binders so the wobble's gesture-end handler runs after the cluster
 * policy's (release the springs only once the drop has fully settled).
 */
export function bindWindowFrame(window: Window, frame: WindowHandle): void {
  // The frame constructor seeds only the band BASE z; assign the real next
  // slot so this window lands in the same monotonic sequence as every other.
  window.setGeometry({
    zIndex: frame.pinned()
      ? nextStickyZ()
      : frame.alwaysOnTop()
        ? nextAlwaysOnTopZ()
        : nextWindowZ(),
  });

  registerWindow(frame);
  frame.onDisconnect(() => unregisterWindow(frame));

  window.setDragClamp((left, top) => clampToViewport(frame, left, top));
  window.setSnapToGrid(snapEnabled);

  let wobble: { end(): void } | null = null;
  window.onFrameEvent((event) => {
    if (event.type === "intent") {
      if (event.intent.type === "activate") bringToFront(frame);
      if (event.intent.type === "collapse") window.toggleCollapse();
      if (event.intent.type === "key-handler-changed") syncWindowKeyHandler(frame);
      return;
    }
    if (event.type === "drag-start") {
      wobble = wobbleGesture(frame, {
        x: event.gesture.pointer.x,
        y: event.gesture.pointer.y,
      });
    }
    if (event.type === "drag-end" || event.type === "resize-end") {
      wobble?.end();
      wobble = null;
    }
    if (event.type === "geometry-settled") frame.emitGeomSettled();
    // A resize wobbles too (Compiz does), pinned at the origin corner.
    if (event.type === "resize-start") wobble = wobbleGesture(frame, null);
  });
}

// ── Geometry: initial layout ───────────────────────────────────────────
// Apps register their own layout callbacks via onLayout(). The WM owns
// the trigger (boot + viewport resize) and the primitives (workingArea,
// snap, setWindowGeom, seedWindowSize) — it has no knowledge of which
// apps exist or where they should sit.

export const snap = (v: number) => Math.round(v / CELL) * CELL;

// `group` scopes the lookup when a title is shared across windows (the
// Amp cluster has its own "Timeline" desktop app distinct from the
// dock Timeline app — both carry title="Timeline" but Amp's
// lives inside group="amp").
/**
 * @param {string} title
 * @param {{ left?: number, top?: number, width?: number, height?: number }} opts
 * @param {string|null} [group]
 */
export function setWindowGeom(
  title: string,
  opts: { left?: number; top?: number; width?: number; height?: number },
  group: string | null = null,
) {
  const sel = group
    ? `${WINDOW_SEL}[name="${title}"][group="${group}"]`
    : `${WINDOW_SEL}[name="${title}"]`;
  const el = document.querySelector<HTMLElement>(sel);
  if (!el) return;
  // Maximized windows own their rect through reapplyMaximized; the
  // initial-layout pass must not stomp on it (e.g. Amp opens
  // maximized on mobile and would jump to its hardcoded coords).
  if (el.classList.contains("maximized")) return;
  const geom: { left?: number; top?: number; width?: number; height?: number } = {};
  if (opts.left != null) geom.left = snap(opts.left);
  if (opts.top != null) geom.top = snap(opts.top);
  if (opts.width != null) geom.width = snap(opts.width);
  if (opts.height != null) geom.height = snap(opts.height);
  windowHandle(el).setFrame(geom);
}

// Return every yore-window in a cluster. Apps that operate on the whole
// group (Arkanoid bouncing a ball across cluster members, Amp's group
// focus + z-stack rules) should call this instead of querying the DOM
// directly — the `group=` attribute is implementation detail of the
// cluster API.
//
// By default detached members are excluded (a window that's been
// dragged out of its dock keeps the group attribute but carries
// `data-detached`). Pass `{ includeDetached: true }` to opt in.
export function getWindowsInGroup(groupId: string, { includeDetached = false } = {}) {
  if (!groupId) return [];
  const sel = includeDetached
    ? `${WINDOW_SEL}[group="${groupId}"]`
    : `${WINDOW_SEL}[group="${groupId}"]:not([data-detached])`;
  return [...document.querySelectorAll(sel)];
}

// Seed a size only when none is set yet. Used for cluster subordinates
// so a browser-resize layout pass doesn't overwrite the user's manual
// resize or redock — initial values are still seeded on first layout.
/**
 * @param {string} title
 * @param {{ width?: number, height?: number }} opts
 * @param {string|null} [group]
 */
export function seedWindowSize(
  title: string,
  opts: { width?: number; height?: number },
  group: string | null = null,
) {
  const sel = group
    ? `${WINDOW_SEL}[name="${title}"][group="${group}"]`
    : `${WINDOW_SEL}[name="${title}"]`;
  const el = document.querySelector<HTMLElement>(sel);
  if (!el) return;
  if (opts.width != null && !el.style.width) el.style.width = snap(opts.width) + "px";
  if (opts.height != null && !el.style.height) el.style.height = snap(opts.height) + "px";
}

type LayoutFn = (ctx: { wa: ReturnType<typeof workingArea>; snap: typeof snap }) => void;
const layoutSubscribers = new Set<LayoutFn>();
// Apps register a fn that runs on every layout pass (boot + viewport
// resize). Receives { wa, snap } so apps don't have to re-import them.
// Returns an unsubscribe handle. Late-registering apps are invoked
// immediately so they land on the right rect without waiting for a
// viewport change.
export function onLayout(fn: LayoutFn) {
  layoutSubscribers.add(fn);
  if (initialLayoutDone) runLayoutFor(fn);
  return () => layoutSubscribers.delete(fn);
}

let initialLayoutDone = false;
function runLayoutFor(fn: LayoutFn) {
  fn({ wa: workingArea(), snap });
}

export function layout() {
  initialLayoutDone = true;
  for (const fn of layoutSubscribers) runLayoutFor(fn);
}

// ── Init ───────────────────────────────────────────────────────────────
export function init() {
  layout();
  window.addEventListener("resize", layout);
  // Give the first regular window initial focus so keyboard nav has
  // something to start from. Skip sticky-band windows (Stickies, dock
  // popovers) — those are passive desktop widgets that shouldn't grab
  // focus from a fresh boot just because they're the only thing on
  // screen.
  const firstWin = document.querySelector(`${WINDOW_SEL}:not(.minimized):not([sticky])`);
  if (firstWin) firstWin.classList.add("active");
}

// ── Desktop-click deactivation ─────────────────────────────────────────
// Clicking the desktop (anywhere outside a window or chrome) removes
// .active from all windows. Carve-out grows as new chrome surfaces appear.
const CHROME_GUARD = `${WINDOW_SEL}, #yore-taskbar, #yore-start-menu, yore-desktop-icon, yore-surface, .yore-context-menu, .yore-popup, dialog.yore-dialog-sheet, .yore-dialog-sheet-dim`;
document.addEventListener("pointerdown", (e) => {
  if ((e.target as HTMLElement).closest(CHROME_GUARD)) return;
  document.querySelectorAll(`${WINDOW_SEL}.active`).forEach((w) => w.classList.remove("active"));
});
