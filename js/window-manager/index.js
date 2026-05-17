// Window manager. Owns everything cross-window:
//   - z-index assignment (named layers + nextWindowZ for the window layer)
//   - struts + workingArea (chrome elements reserve screen edges)
//   - focus / activation stack + key-handler stack bridge
//   - geometry: initial layout, clampToViewport, viewport-resize listener
//
// Per-window DOM behavior (drag, resize, collapse, applyHeight) stays in
// cb-window.js — that's element-bound gesture handling. The WM owns the
// stateful, cross-window concerns.
//
// Lifecycle operations (close, minimize, maximize, restore, show, hide) and
// the FLIP animation live in ./animation.js — added when the taskbar lands.

import { CELL } from '../state.js';
import { pushHandler } from '../keyboard.js';
import { emit as busEmit } from '../bus.js';

// Bus topic for window register/unregister/class-change events.
// Subscribers re-derive state from listWindows() / classList.
export const TOPIC_WINDOWS_CHANGED = 'cb.windows.changed';

// ── Z-index layers ─────────────────────────────────────────────────────
// Single source of truth, mirrored as CSS vars in tokens.css. Adding a
// new layer is one constant here + one --z-* in tokens.css.

export const Z = Object.freeze({
  background:   0,   // canvas-grid
  desktop:     10,   // cb-desktop, desktop icons
  windowBase: 100,   // cb-window stack — auto-incremented from here
  modal:      800,   // start menu, context menus, toasts
  taskbar:   1000,   // cb-taskbar — always above everything below
  vignette:  1800,   // #vignette overlay
  saver:     2000,   // #saver-backdrop + saver visual takeover
  lock:      2100,   // saver lock prompt
});

let nextWin = Z.windowBase;
export function nextWindowZ() {
  nextWin++;
  // ~900 slots before colliding with the taskbar layer. Effectively
  // unreachable, but wrap defensively so a runaway focus loop can't push
  // a window into the taskbar's range.
  if (nextWin >= Z.taskbar) nextWin = Z.windowBase;
  return nextWin;
}

// reflowCluster lives in cb-window.js but layout() needs to call it
// after positioning a cluster's lead. cb-window.js registers the function
// here at module load — keeps the dependency one-way (cb-window already
// imports from window-manager) without a circular static import.
let _reflowCluster = null;
export function registerReflowCluster(fn) { _reflowCluster = fn; }

// ── Struts / working area ──────────────────────────────────────────────
// Chrome elements (taskbar, future menubar/sidebar) register the edges
// they occupy. workingArea() returns the rect windows are allowed in.
// Layout, clamp, and maximize all read from this — no hard-coded
// TASKBAR_H constants anywhere.

const struts = new Set();

export function reserveStrut({ edge, size }) {
  const strut = { edge, size };
  struts.add(strut);
  onChrome();
  return () => { struts.delete(strut); onChrome(); };
}

export function workingArea() {
  let top = 0, left = 0;
  let right = window.innerWidth, bottom = window.innerHeight;
  for (const s of struts) {
    const px = typeof s.size === 'function' ? s.size() : s.size;
    if (s.edge === 'top')    top    += px;
    if (s.edge === 'bottom') bottom -= px;
    if (s.edge === 'left')   left   += px;
    if (s.edge === 'right')  right  -= px;
  }
  return { top, left, right, bottom, width: right - left, height: bottom - top };
}

// Chrome change (strut added/removed) re-clamps + re-applies maximized
// rects. Window viewport-resize is handled by the same path.
function onChrome() {
  clampAllWindows();
  reapplyMaximized();
}

// ── Window registry ────────────────────────────────────────────────────
// Source of truth for "which windows currently exist". cb-window's
// connectedCallback registers; disconnectedCallback unregisters. The
// taskbar's task-button strip subscribes via cb.windows.changed — it does NOT
// query the DOM directly. State derived per window: { visible, minimized,
// active, lead?, group?, title }. Listeners fire on register/unregister
// and on any classList change that affects visibility/activation
// (mutation-observed on each registered element).

const windows = new Set();

export function registerWindow(win) {
  if (windows.has(win)) return;
  windows.add(win);
  observeWindowState(win);
  emitChange();
}

export function unregisterWindow(win) {
  if (!windows.has(win)) return;
  windows.delete(win);
  stopObservingWindowState(win);
  emitChange();
}

// Snapshot of currently-registered windows. Taskbar re-derives state
// (visible / active / minimized) from classList per call.
export function listWindows() {
  return [...windows];
}

function emitChange() {
  busEmit(TOPIC_WINDOWS_CHANGED);
}

// MutationObserver per registered window watches for class changes that
// affect what the taskbar shows (`minimized`, `active`, `maximized`).
// Single shared observer is simpler but a per-window observer with a
// shared callback is cheap too and survives observer churn cleanly.
const observers = new WeakMap();
function observeWindowState(win) {
  const obs = new MutationObserver(emitChange);
  // Watch class (active/minimized/maximized), data-closed (set by
  // window-actions.closeWindow), and title/label (apps like Notes mutate
  // these when the underlying doc changes — the taskbar label has to
  // follow).
  obs.observe(win, { attributes: true, attributeFilter: ['class', 'data-closed', 'title', 'label'] });
  observers.set(win, obs);
}
function stopObservingWindowState(win) {
  const obs = observers.get(win);
  if (obs) { obs.disconnect(); observers.delete(win); }
}

// ── Focus / activation stack ───────────────────────────────────────────

let activeStack = [];

export function bringToFront(win) {
  // Group windows share focus: clicking any member raises the whole group
  // and marks them all .active so the active styling reads as one cluster.
  const group = win.getAttribute('group');
  const groupMembers = group
    ? [...document.querySelectorAll(`cb-window[group="${group}"]`)]
    : [win];

  // Idempotent class ops: the underlying `set attribute value` step runs
  // unconditionally per the DOM spec, so classList.add/remove on a value
  // that's already in the right state still fires our MutationObserver
  // and emits cb.windows.changed. Skip the ones that wouldn't change
  // anything so repeat-clicks on the same window are silent.
  document.querySelectorAll('cb-window.active').forEach(w => {
    if (!groupMembers.includes(w)) w.classList.remove('active');
  });

  // Assign sequential z-indices within the group so any group click brings
  // them all up. Order ascending by offsetTop so the bottom-most window
  // ends up on top of the stack — otherwise the box-shadow of an upper
  // docked window paints a visible strip over the next member below it.
  groupMembers.sort((a, b) => a.offsetTop - b.offsetTop);
  for (const m of groupMembers) {
    m.style.zIndex = nextWindowZ();
    if (!m.classList.contains('active')) m.classList.add('active');
    activeStack = activeStack.filter(w => w !== m);
    activeStack.push(m);
  }
  syncActiveAppHandler(win);
}

export function focusPrevious() {
  for (let i = activeStack.length - 1; i >= 0; i--) {
    const w = activeStack[i];
    if (!w.classList.contains('minimized') && document.body.contains(w)) {
      bringToFront(w);
      return;
    }
  }
  const visible = [...document.querySelectorAll('cb-window:not(.minimized)')];
  if (visible.length) {
    visible.sort((a, b) => (parseInt(b.style.zIndex) || 0) - (parseInt(a.style.zIndex) || 0));
    bringToFront(visible[0]);
  }
}

export function removeFromActiveStack(win) {
  activeStack = activeStack.filter(w => w !== win);
  clearAppHandlerIf(win);
}

// Back-compat alias used by the dock animation + various apps.
export { bringToFront as activateWindow };

// ── Key handler stack bridge ───────────────────────────────────────────
// Exactly one app-tier handler is on the broker stack at any time —
// belonging to the currently-active cb-window (or its group lead). The
// activation path pushes; minimize / removal pops. Apps set their handler
// via win.setKeyHandler(fn) once; they never have to touch the broker or
// check "am I visible / active" themselves.

let activeAppHandler = null;

function syncActiveAppHandler(win) {
  // Group windows share focus — the group lead owns the handler so a click
  // on a subordinate (e.g. the Player's Viz pane) still routes keys to the
  // lead's handler.
  const group = win && win.getAttribute && win.getAttribute('group');
  const lead = group
    ? document.querySelector(`cb-window[group="${group}"][group-lead]`) || win
    : win;
  if (activeAppHandler && activeAppHandler.win === lead) return;
  if (activeAppHandler) { activeAppHandler.unregister(); activeAppHandler = null; }
  const fn = lead && lead._keyHandler;
  if (typeof fn === 'function') {
    activeAppHandler = {
      win: lead,
      unregister: pushHandler('app:' + (lead.getAttribute('title') || 'window'), fn),
    };
  }
}

function clearAppHandlerIf(win) {
  if (activeAppHandler && activeAppHandler.win === win) {
    activeAppHandler.unregister();
    activeAppHandler = null;
  }
}

// Called by the minimize/hide/close path: if `win` (or any window in its
// group) owns the live handler, drop it. Without this hook, hiding the last
// visible window would leave its keyHandler on the stack — the user could
// still trigger app-key actions with no window on screen.
export function notifyWindowDeactivated(win) {
  if (!activeAppHandler) return;
  const lead = activeAppHandler.win;
  const group = lead && lead.getAttribute && lead.getAttribute('group');
  if (lead === win) clearAppHandlerIf(lead);
  else if (group && win.getAttribute && win.getAttribute('group') === group) {
    if (lead.classList.contains('minimized')) clearAppHandlerIf(lead);
  }
}

// Called by cb-window.setKeyHandler after the handler is stored on the
// element. Refreshes the broker stack if this window is currently active.
export function syncWindowKeyHandler(win) {
  if (win.classList.contains('active')) syncActiveAppHandler(win);
}

// ── Geometry: clamp ────────────────────────────────────────────────────
// How much of the titlebar must remain horizontally visible so the user
// can always grab it again. Vertically the entire titlebar must stay in
// the working area — there's no point keeping a window if its drag handle
// can't be reached.
const MIN_TITLEBAR_VIS_X = 80;

export function clampToViewport(win, left, top) {
  const titlebar = win.querySelector('cb-titlebar');
  const titlebarH = (titlebar && titlebar.offsetHeight) || 30;
  const winW = win.offsetWidth || 200;
  const wa = workingArea();
  const minL = wa.left - (winW - MIN_TITLEBAR_VIS_X);
  const maxL = wa.right - MIN_TITLEBAR_VIS_X;
  const minT = wa.top;
  const maxT = wa.bottom - titlebarH;
  return {
    left: Math.max(minL, Math.min(maxL, left)),
    top:  Math.max(minT, Math.min(maxT, top)),
  };
}

function clampAllWindows() {
  for (const win of document.querySelectorAll('cb-window:not(.minimized)')) {
    if (win.classList.contains('maximized')) continue;
    const L = parseFloat(win.style.left);
    const T = parseFloat(win.style.top);
    if (Number.isNaN(L) || Number.isNaN(T)) continue;
    const { left, top } = clampToViewport(win, L, T);
    if (left !== L) win.style.left = left + 'px';
    if (top !== T)  win.style.top  = top  + 'px';
  }
}

function reapplyMaximized() {
  const wa = workingArea();
  for (const win of document.querySelectorAll('cb-window.maximized:not(.minimized)')) {
    win.style.left = wa.left + 'px';
    win.style.top = wa.top + 'px';
    win.style.width = wa.width + 'px';
    win.style.height = wa.height + 'px';
    if (typeof win.applyHeight === 'function') win.applyHeight(wa.height);
  }
}

window.addEventListener('resize', () => {
  clampAllWindows();
  reapplyMaximized();
});

// ── Geometry: initial layout ───────────────────────────────────────────
// Replaces js/windows.js layoutWindows. Reads workingArea() — taskbar
// height comes from the taskbar's registered strut, no hard-coded reserves.

const snap = v => Math.round(v / CELL) * CELL;

export function layout() {
  const wa = workingArea();
  const P = 30;
  const gap = 20;

  const availW = wa.width - P * 2;
  const leftWidth = 360;
  let rightWidth = snap(Math.min(560, availW - leftWidth - gap));
  if (rightWidth < 320) rightWidth = 320;

  const leftLeft = wa.left + P;

  // `group` scopes the lookup when a title is shared across windows (the
  // Player cluster has its own "Timeline" desktop app distinct from the
  // dock Timeline app — both carry title="Timeline" but the player's
  // lives inside group="player").
  function set(title, opts, group = null) {
    const sel = group
      ? `cb-window[title="${title}"][group="${group}"]`
      : `cb-window[title="${title}"]`;
    const el = document.querySelector(sel);
    if (!el) return;
    // Maximized windows own their rect through reapplyMaximized; the
    // initial-layout pass must not stomp on it (e.g. Player opens
    // maximized on mobile and would jump to its hardcoded midLeft/topY).
    if (el.classList.contains('maximized')) return;
    if (opts.left != null) el.style.left = snap(opts.left) + 'px';
    if (opts.top != null) el.style.top = snap(opts.top) + 'px';
    if (opts.width != null) el.style.width = snap(opts.width) + 'px';
    if (opts.height != null) el.style.height = snap(opts.height) + 'px';
  }

  // Seed a size only when none is set yet. Used for cluster subordinates
  // so a browser-resize layout pass doesn't overwrite the user's manual
  // resize or redock — initial values are still seeded on first layout.
  function seedSize(title, opts, group = null) {
    const sel = group
      ? `cb-window[title="${title}"][group="${group}"]`
      : `cb-window[title="${title}"]`;
    const el = document.querySelector(sel);
    if (!el) return;
    if (opts.width != null && !el.style.width) el.style.width = snap(opts.width) + 'px';
    if (opts.height != null && !el.style.height) el.style.height = snap(opts.height) + 'px';
  }

  const midWidth = 340;
  const sideWidth = 340;
  const midLeft = snap(leftLeft + sideWidth + gap);

  set('Contact', { left: leftLeft + 20, top: wa.top + P + 80, width: leftWidth });

  // Default player cluster layout:
  //   Player (controls) at top-left; Viz docked below it. Playlist sits
  //   to the right of Player, spanning Player + Viz vertically so its
  //   bottom edge lines up with Viz's. Sequencer mounts hidden — it has
  //   a position prepped (below Viz) for when the SQ toggle reveals it.
  const playerW = 360;
  const playlistW = 320;
  const playerY = wa.top + P + 100;
  const ctrlH = 140;
  const vizH = 150;
  const sequencerH = 140;
  // Lead (Player) gets its hardcoded position. Subordinates only have
  // a default size seeded — reflowCluster then positions them from
  // their current dock-to/dock-side, so user redocks survive a resize.
  set('Player', { left: midLeft, top: playerY, width: playerW, height: ctrlH }, 'player');
  seedSize('Viz',       { width: playerW,   height: vizH },         'player');
  seedSize('Playlist',  { width: playlistW, height: ctrlH + vizH }, 'player');
  seedSize('Sequencer', { width: playerW,   height: sequencerH },   'player');
  _reflowCluster?.('player');
}

// ── Init ───────────────────────────────────────────────────────────────
export function init() {
  layout();
  window.addEventListener('resize', layout);
  const firstWin = document.querySelector('cb-window:not(.minimized)');
  if (firstWin) firstWin.classList.add('active');
}

// ── Desktop-click deactivation ─────────────────────────────────────────
// Clicking the desktop (anywhere outside a window or chrome) removes
// .active from all windows. Carve-out grows as new chrome surfaces appear.
const CHROME_GUARD = 'cb-window, cb-taskbar, cb-start-menu, cb-start-button, cb-task-button, cb-tray, cb-tray-icon, cb-desktop-icon, .cb-context-menu, .cb-popup';
document.addEventListener('pointerdown', (e) => {
  if (e.target.closest(CHROME_GUARD)) return;
  document.querySelectorAll('cb-window.active').forEach(w => w.classList.remove('active'));
});
