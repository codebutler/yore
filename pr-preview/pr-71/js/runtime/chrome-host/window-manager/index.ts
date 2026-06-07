// pc-ui v2 window manager (host realm). Owns the cross-window state that no
// single Window widget can: the focus / activation stack, per-band z-order
// assignment, the activate/deactivate hook firing, the modal & sheet host
// registry, and the global host-realm composedPath() drag handlers (titlebar
// drags originate inside per-window shadow roots, so the document-level pointer
// handlers must walk composedPath() to find the owning Window — see CLAUDE.md
// §Shadow DOM). Windows are keyed by their stable `instanceKey`, NOT by DOM
// element identity. The pure ordering/banding math is in ./focus-stack.ts and
// is bun-tested there; this module is the DOM-coupled orchestration around it.

import {
  Z,
  createZAllocator,
  bandOf,
  raise,
  drop,
  topMost,
  focusPrevious as pickPrevious,
  type WindowBand,
} from "./focus-stack.ts";

// Per-window control runs through the WindowHandle each realized Window yields
// (z/active/attention/geometry/display/grip/reads/minimize) — held in the
// `handles` map below, keyed by instanceKey; this module touches no `el`. The
// SHARED windowing service (the document titlebar-drag hit-test) is the
// platform's `windowing`, reached via windows(); the modal scrim is an agnostic
// float (scrim.tsx) the WM owns directly, not a platform service.
import { activePlatform } from "/js/platform/contract.ts";
import type { WindowHandle } from "/js/platform/contract.ts";
import { mountModalScrim } from "/js/runtime/chrome-host/scrim.tsx";

export { Z };
export type { WindowBand };

// What a Window widget registers. The element is the realized host node (the
// window root in the document); hooks fire on activation transitions. `group`
// ties cluster members together (carried clusters algorithm). Geometry flags
// pick the z-band.
// The WM's central per-window record — MACHINE-ID + agnostic policy data ONLY.
// It holds NO DOM node: the realized frame lives solely in the DOM platform's
// PRIVATE key→el registry (platform/dom/windowing), keyed by instanceKey; every
// per-window op routes through the inert WindowHandle (handleFor(key)), never an el.
// Keyboard routing is projected through the keyboard broker (pushWindowHandler),
// not a raw handler stored here. This keeps the window-manager policy
// realm-agnostic — it drives windows through inert WindowHandles + the platform's
// pointer drag-host, never a raw el.
export interface WindowEntry {
  instanceKey: string;
  // The window's title (Window `title` prop) — the taskbar task-button label.
  title?: string;
  // The window's icon (Window `icon` prop) — an icon name (px-/recipes/icon.ts
  // resolvable) the taskbar draws beside the task-button label. Data only; the
  // Window widget populates it and the taskbar reads it via listWindows().
  icon?: string;
  // Whether this window earns a taskbar task button: a normal titled window —
  // not utility / modal / noTaskButton, and not a non-lead cluster subordinate
  // (the lead represents the whole cluster). Computed by the Window widget.
  taskbarEligible?: boolean;
  group?: string | null;
  sticky?: boolean;
  alwaysOnTop?: boolean;
  // True while minimized (excluded from focusPrevious/topMost eligibility).
  minimized?: boolean;
  // Activation lifecycle hooks (Window widget props onActivate/onDeactivate).
  onActivate?: () => void;
  onDeactivate?: () => void;
  /** Active-only titlebar (v1 sticky note): while inactive, roll the titlebar up by
   *  this many px (top += N, height -= N — bottom edge + body contents pinned),
   *  reversed on activate. See setRollup(). `activeHeight` is the Window `height` prop
   *  (the ACTIVE frame total — titlebar + body); setRollup sets height absolutely off
   *  it. `rolledUp` tracks the applied state to avoid double-shift. */
  inactiveRollupTop?: number;
  activeHeight?: number;
  rolledUp?: boolean;
  /** Window `onGeometryChange` — fired with the window's final {x,y,w,h} (px)
   *  when the user commits a drag (via the drag bridge's onDropped) or a resize
   *  (from the realizer). Lets an app persist geometry without watching its own
   *  frame el (the realm-safe replacement for v1's style MutationObserver). */
  onGeometryChange?: (geo: { x: number; y: number; w: number; h: number }) => void;
  /** Sheet windows (Window `sheet` prop) attach to this parent instanceKey — the
   *  injected sheet attacher glues the dim/inert/positioning on register. */
  sheetParent?: string;
  /** Called when the sheet's dim is pressed (Window onScrimDismiss). */
  onScrimDismiss?: () => void;
  // Programmatic close: the Window widget's own close() (runs onBeforeClose →
  // popModal → cluster cascade → unregister → el.remove → onClose). Stored so a
  // host-realm caller that only has the instanceKey (the dialog host, a Quit
  // action) can trigger the SAME teardown the × button does — see closeWindow().
  close?: () => void | Promise<void>;
  // Maximize state tracked here so toggleMaximize() can be called from the
  // taskbar context menu.
  maximized?: boolean;
  /** Geometry snapshot taken just before maximizing — restored on un-maximize. */
  preMaxGeometry?: { left: string; top: string; width: string; height: string };
  /** App registry id — set by boot.ts after mountWidget to enable appPath lookup. */
  appId?: string;
  /** True while this window has an unacknowledged attention request (taskbar pulse). */
  attention?: boolean;
  /** Whether the task-button context menu offers Minimize/Maximize/Close — the
   *  realized chrome's showMinimize/showMaximize/showClose (titlebar present, the
   *  matching no* flag not set, not a cluster subordinate). Data only; the Window
   *  widget populates them so the taskbar never reads a frame el for the flags. */
  canMinimize?: boolean;
  canMaximize?: boolean;
  canClose?: boolean;
  /** Host-side teardown fired once when this window leaves the registry (the close
   *  flow / cluster cascade → unregisterWindow). Boot uses it to dispose the app
   *  mount's Solid owner so the app's onCleanup runs (store subscriptions, timers,
   *  tray icons) and the body-level shadow host is removed — closing a window must
   *  not leak the reactive root. Not app-facing (set host-side at mount). */
  onTeardown?: () => void;
}

// ── Registry + stack state ─────────────────────────────────────────────────
const entries = new Map<string, WindowEntry>();
// The per-window control handle each realized Window yields. The WM drives every
// per-window DOM op through `handleFor(key)` — never an el, never the windowing
// service's keyed methods (those are gone; only the shared service remains).
const handles = new Map<string, WindowHandle>();
function handleFor(key: string): WindowHandle | undefined {
  return handles.get(key);
}
/** The inert per-window control handle for `key`, or undefined. The agnostic seam
 *  for host-realm code (the sheet host) to drive a window WITHOUT a frame el. */
export function windowHandle(key: string): WindowHandle | undefined {
  return handleFor(key);
}
let stack: string[] = []; // instanceKeys, most-recently-active LAST
// The window that currently holds activation (received onActivate, no matching
// onDeactivate since). Tracked explicitly — NOT inferred from topMost(stack) —
// because after the active window closes/minimizes, the residual stack top has
// not yet received onActivate and must transition inactive→active.
let activeKey: string | null = null;
const zAlloc = createZAllocator();

// The titlebar-drag hit-test + the close-time registry cleanup ride the active
// platform's POINTER source (the WM is realm-agnostic decision logic; the host
// hit-test never reaches the WM as an el). Per-window control is a WindowHandle
// (handleFor). Lazy accessor so this module stays importable headlessly + before
// the platform is registered; every caller runs at runtime, after provideDomPlatform().
function dragHost() {
  return activePlatform().pointer;
}

// Bus topic emitted whenever the window set or activation changes; chrome
// (taskbar, dock) re-derives its state from listWindows(). Lazily resolved so
// this module stays importable headlessly (the test never triggers emits).
let emitChange: () => void = () => {};
export function setChangeNotifier(fn: () => void): void {
  emitChange = fn;
}

// Sheet attacher — INJECTED by boot (setSheetAttacher) to break the import cycle
// (the sheet host imports windowHandle from here; this module must not import it
// back). On register, a sheet window's dim/inert/positioning is glued here so ANY
// Window with the `sheet` prop is self-sufficient — not just dialog-created ones.
// Returns a teardown the WM runs at close-start (popModal), before the close fade.
let sheetAttacher: ((sheetKey: string, parentKey: string, onDismiss: () => void) => () => void) | null = null;
export function setSheetAttacher(fn: typeof sheetAttacher): void {
  sheetAttacher = fn;
}
const sheetTeardowns = new Map<string, () => void>();
function tearDownSheet(key: string): void {
  const td = sheetTeardowns.get(key);
  if (td) {
    sheetTeardowns.delete(key);
    td();
  }
}

// Register a window: the agnostic `entry` record + the per-window `handle` (the
// realizer also registers the el with the DOM-internal windowing registry for the
// drag hit-test / scrim). The WM struct carries neither the DOM node nor a keyed
// service — only the inert handle.
export function registerWindow(entry: WindowEntry, handle: WindowHandle): void {
  entries.set(entry.instanceKey, entry);
  handles.set(entry.instanceKey, handle);
  // Sheet glue (registered first above, so windowHandle(sheetKey) resolves). The
  // attacher drives the parent + sheet through their WindowHandles.
  if (entry.sheetParent && sheetAttacher) {
    sheetTeardowns.set(
      entry.instanceKey,
      sheetAttacher(entry.instanceKey, entry.sheetParent, entry.onScrimDismiss ?? (() => {})),
    );
  }
  // Active-only titlebar (v1 sticky): a window that registers while NOT the active
  // one starts rolled up (titlebar hidden) until it gains focus.
  if (entry.inactiveRollupTop && activeKey !== entry.instanceKey) setRollup(entry, true);
  emitChange();
}

export function unregisterWindow(instanceKey: string): void {
  const e = entries.get(instanceKey);
  if (!e) return;
  // Hand focus to the previous eligible window if this one is currently active.
  const wasActive = activeKey === instanceKey;
  // Clear the active-chrome attribute on the closing frame before it leaves the
  // registry (so a re-realized same-key window doesn't inherit a stale state).
  handleFor(instanceKey)?.clearActive();
  // Safety net: a sheet normally tears down in popModal (close-start); catch any
  // sheet window removed without going through it (no-op if already torn down).
  tearDownSheet(instanceKey);
  entries.delete(instanceKey);
  handles.delete(instanceKey);
  dragHost().unregister(instanceKey);
  stack = drop(stack, instanceKey);
  if (wasActive) {
    activeKey = null;
    const prev = pickPrevious(stack, isEligible, instanceKey);
    if (prev) activate(prev);
  }
  // Fire the host-side mount-owner teardown (boot wired this to dispose the app's
  // Solid root). Runs after the registry no longer holds the entry, so a cleanup
  // that queries the WM sees the window already gone.
  e.onTeardown?.();
  emitChange();
}

export function getWindow(instanceKey: string): WindowEntry | undefined {
  return entries.get(instanceKey);
}

// Programmatically close a window by key — triggers the SAME teardown path as
// the titlebar × (onBeforeClose guard, modal pop, cluster cascade, onClose). A
// no-op if the key is unknown. Used by the dialog host (OK/Cancel resolve →
// close) and any "Quit"/"Done" affordance that closes a window it didn't build.
export function closeWindow(instanceKey: string): void {
  void entries.get(instanceKey)?.close?.();
}

export function listWindows(): WindowEntry[] {
  return [...entries.values()];
}

// Allocate the next z for a floating POPUP (menu / toast / popover / tooltip) —
// the WM is the single z-authority for every band, so popups get their z here
// (the `popup` band, above modal/taskbar) instead of hardcoding a Z.* constant.
// Each call returns a fresh increasing z, so a later popup (a flyout, a newer
// toast) stacks above an earlier one.
export function popupZ(): number {
  return zAlloc.next("popup");
}

// Eligibility for "the active window" / focusPrevious: must exist, be
// connected to the document, not minimized, and not sticky (stickies are a
// background band, never the focused window — matches v1).
function isEligible(key: string): boolean {
  const e = entries.get(key);
  if (!e) return false;
  if (e.minimized) return false;
  if (e.sticky) return false;
  return handleFor(key)?.isConnected() ?? false;
}

// ── Active-chrome attribute (single source of truth for the window LOOK) ─────
// v1 drives all inactive-window styling off one `.active` class that
// bringToFront removes from every other cb-window and adds to the focused group
// (js/window-manager/index.js:199-218). v2 mirrors that with a `data-active`
// attribute the WM stamps on the frame element: the Window widget's emotion
// keys its active-vs-inactive titlebar pinstripe, frame dim, and inert buttons
// off `&:not([data-active])`. This is the ONE place the attribute is toggled, so
// the chrome reactively follows focus on activate / minimize / close — without
// the Window widget needing to subscribe to the WM. (App onActivate/onDeactivate
// hooks fire separately and are unaffected.)
function setActiveAttr(entry: WindowEntry, active: boolean): void {
  // Group focus is shared in v1: the whole cluster lights active together. So
  // when the entry carries a group, mark every registered member.
  for (const m of groupMembers(entry)) handleFor(m.instanceKey)?.setActive(active);
}

// Active-only-titlebar roll-up (v1 sticky note): the sticky's titlebar collapses to
// 0 height when the frame loses focus (CSS, gated on the frame's `data-active` — see
// the sticky frame chrome), so the content-driven frame height auto-shrinks by N.
// This TOP-ONLY shift (`top += N` when inactive) keeps the BOTTOM edge pinned, so the
// body stays put while the titlebar appears/disappears ABOVE it. No-op unless the
// entry declared `inactiveRollupTop`. `applyGeometry` does NOT fire onGeometryChange,
// and an inactive window can't be dragged (titlebar gone), so this transient shift
// never reaches the app's persist path — the persisted geometry is always ACTIVE.
function setRollup(entry: WindowEntry, rolledUp: boolean): void {
  const n = entry.inactiveRollupTop;
  const ah = entry.activeHeight;
  if (!n || ah == null || entry.rolledUp === rolledUp) return;
  const h = handleFor(entry.instanceKey);
  if (!h) return;
  // HEIGHT is ABSOLUTE off the stored active height (the Window `height` prop = the
  // ACTIVE frame total: titlebar + body). active → ah; inactive → ah − N. This is
  // deterministic — NOT derived from readGeometry().height (which is "" since the
  // height comes from the emotion class) nor measure() (stale across a synchronous
  // register→activate pair). Frames are border-box, so inline height == rendered.
  // TOP is relative: read the current inline top and shift ±N. A drag only happens
  // while ACTIVE (titlebar visible), and onGeometryChange persists the active top, so
  // reading the current top always gives "active top (+N if currently rolled up)".
  // The sticky titlebar is already display:none when inactive (frame chrome); this
  // shrinks the frame to match so the BODY rect (and its contents) stay pinned in
  // screen space while the titlebar strip appears/disappears ABOVE it (v1 parity).
  const top = parseFloat(h.readGeometry().top);
  if (!Number.isFinite(top)) return;
  if (rolledUp) h.applyGeometry({ top: `${top + n}px`, height: `${ah - n}px` });
  else h.applyGeometry({ top: `${top - n}px`, height: `${ah}px` });
  entry.rolledUp = rolledUp;
}

// ── Activation ──────────────────────────────────────────────────────────────
// activate() raises a window (and its whole cluster group) to the top of the
// focus stack, assigns fresh z within each member's band, fires
// onDeactivate on the previously-active window and onActivate on the new one,
// stamps `data-active` on the new window/group (clearing it on the previously-
// active one so its chrome dims) and reflows the cluster so co-activated members
// stay stacked correctly.
export function activate(instanceKey: string): void {
  const entry = entries.get(instanceKey);
  if (!entry) return;

  const prevActive = activeKey;
  if (prevActive === instanceKey) {
    // Already active: still re-raise z (a repeat click should bring it over any
    // sibling raised since) but skip the hook churn.
    assignZ(entry);
    raiseGroupZ(entry);
    return;
  }

  // Group members share focus: clicking any member raises the whole group.
  const members = groupMembers(entry);
  // Sort ascending by (left+top) so windows further down/right paint on top —
  // box-shadows fall down-and-right (carried from v1's bringToFront).
  const offsetSum = (key: string): number =>
    (handleFor(key)?.offsetLeft() ?? 0) + (handleFor(key)?.offsetTop() ?? 0);
  members.sort((a, b) => offsetSum(a.instanceKey) - offsetSum(b.instanceKey));
  for (const m of members) {
    assignZ(m);
    stack = raise(stack, m.instanceKey);
    // Activating a window clears any pending attention pulse — matches v1
    // js/window-manager/index.js:219-221 bringToFront attention removal. Clear
    // BOTH the entry field (the source of truth the taskbar reads) and the
    // rendered attr, so they stay in sync.
    if (m.attention) {
      m.attention = false;
      handleFor(m.instanceKey)?.clearAttention();
    }
  }

  // Fire deactivate on the previously-active (if it isn't part of this group),
  // then activate on the clicked window. The `data-active` attribute moves with
  // the activation so the previously-active window's chrome dims and the new
  // one's lights up (v1's `.active` class swap — see setActiveAttr).
  if (prevActive && prevActive !== instanceKey) {
    const prevEntry = entries.get(prevActive);
    if (prevEntry && !members.includes(prevEntry)) {
      setActiveAttr(prevEntry, false);
      prevEntry.onDeactivate?.();
      setRollup(prevEntry, true); // active-only titlebar: roll up the now-inactive window
    }
  }
  activeKey = instanceKey;
  setActiveAttr(entry, true);
  entry.onActivate?.();
  setRollup(entry, false); // active-only titlebar: unroll the now-active window

  // Co-activated cluster members reflow so they stay snapped together.
  if (entry.group) reflowCluster(entry.group);
  emitChange();
}

// Clear activation entirely so no window is focused — e.g. a click on the empty
// desktop background. Mirrors v1's desktop-click deactivation, which removes
// `.active` from every window (legacy/window-manager/index.js §Desktop-click
// deactivation). The stack order is preserved, so the next activate() still
// raises the right window.
export function deactivateActive(): void {
  if (!activeKey) return;
  const e = entries.get(activeKey);
  activeKey = null;
  if (e) {
    setActiveAttr(e, false);
    e.onDeactivate?.();
  }
  emitChange();
}

// All registered members of a window's group (or just the window itself if it
// has no group).
function groupMembers(entry: WindowEntry): WindowEntry[] {
  if (!entry.group) return [entry];
  return [...entries.values()].filter((e) => e.group === entry.group);
}

function assignZ(entry: WindowEntry): void {
  // A modal window rides the modal band, pinned one slot above its own scrim.
  // pushModal owns the pairing (window = Z.modal + (stackIndex+1)*2, scrim =
  // that - 1); re-derive it here so a later activate() — e.g. focusing the OK
  // button — keeps the modal above its scrim instead of dropping it into the
  // normal window band, where the full-viewport scrim would paint over the dialog.
  const modalIdx = modals.findIndex((m) => m.id === entry.instanceKey);
  if (modalIdx >= 0) {
    handleFor(entry.instanceKey)?.setZ(Z.modal + (modalIdx + 1) * 2);
    return;
  }
  const band: WindowBand = bandOf(entry);
  handleFor(entry.instanceKey)?.setZ(zAlloc.next(band));
}

// Re-raise z for an already-active window's whole group (repeat-click case).
function raiseGroupZ(entry: WindowEntry): void {
  for (const m of groupMembers(entry)) {
    if (m !== entry) assignZ(m);
  }
}

// The window a new sheet/dialog should attach to: the most-recently-active,
// still-eligible window. Null on an empty desktop (caller falls back to a
// full-screen modal). Mirrors v1's activeWindow().
export function activeWindow(): WindowEntry | null {
  // Prefer the explicitly-tracked active window; fall back to the stack top
  // when activeKey is cleared but a window is still up.
  if (activeKey && isEligible(activeKey)) return entries.get(activeKey) ?? null;
  const key = topMost(stack, isEligible);
  return key ? (entries.get(key) ?? null) : null;
}

// The raw focused window key — the window that explicitly holds activation, or
// null after a desktop-click defocus. UNLIKE activeWindow(), this does NOT fall
// back to the stack top, so the taskbar's active task-button reflects REAL focus
// (none, after a desktop click) while activeWindow() keeps the fallback for
// attaching a new dialog/sheet to the front-most window.
export function focusedKey(): string | null {
  return activeKey;
}

// Request attention on a window — sets the attention flag and fires emitChange()
// so the taskbar task-button pulse animates. Skipped when the window is already
// active and visible (the user is looking at it — v1 window-actions.js:197).
// activate()/bringToFront already clears attention (see activate() above).
export function requestAttention(instanceKey: string): void {
  const e = entries.get(instanceKey);
  if (!e) return;
  // Skip if already active and not minimized (v1 parity: only pulse when hidden).
  if (activeKey === instanceKey && !e.minimized) return;
  e.attention = true;
  handleFor(instanceKey)?.setAttention();
  emitChange();
}

// Mark a window minimized/restored so eligibility recomputes; if minimizing
// the active window, focus moves to the previous eligible one.
export function setMinimized(instanceKey: string, minimized: boolean): void {
  const e = entries.get(instanceKey);
  if (!e) return;
  const wasActive = activeKey === instanceKey;
  e.minimized = minimized;
  if (minimized && wasActive) {
    activeKey = null;
    setActiveAttr(e, false);
    e.onDeactivate?.();
    const prev = pickPrevious(stack, isEligible, instanceKey);
    if (prev) activate(prev);
  }
  emitChange();
}

// Minimize / restore a window by key — the path the titlebar minimize button AND
// the taskbar task buttons share. Both run the genie-to-taskbar FLIP (v1
// window-actions.js): minimizeWindow morphs the frame to its task button then
// (on completion) marks it minimized + hands focus to the previous window —
// matching v1's focusPrevious-in-onComplete; restoreWindow clears minimized,
// raises + activates it, and reverse-morphs it back from the button (which also
// re-shows the frame). Re-entrant calls during an in-flight FLIP are ignored.
export function minimizeWindow(instanceKey: string): void {
  const e = entries.get(instanceKey);
  if (!e || (handleFor(instanceKey)?.isAnimating() ?? false)) return;
  handleFor(instanceKey)?.minimizeToTaskbar(() => setMinimized(instanceKey, true));
}
export function restoreWindow(instanceKey: string): void {
  const e = entries.get(instanceKey);
  if (!e || (handleFor(instanceKey)?.isAnimating() ?? false)) return;
  setMinimized(instanceKey, false);
  activate(instanceKey);
  handleFor(instanceKey)?.restoreFromTaskbar();
}

// Fade-out hide / fade-in show — the app-VISIBILITY toggle (v1 mod.hide()/show(),
// e.g. clicking the taskbar clock). Distinct from minimize's instant display
// toggle: the frame fades over its 0.5s opacity transition before/after the
// display flip, matching v1's cb-window .fade-in.visible opacity animation.
// Cancellable so a rapid re-toggle mid-fade doesn't strand the window hidden.
const FADE_MS = 500; // matches the Window frame's `transition: opacity 0.5s`.
const fadeTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function hideWindow(instanceKey: string): void {
  const e = entries.get(instanceKey);
  if (!e) return;
  handleFor(instanceKey)?.setOpacity("0");
  const t = setTimeout(() => {
    handleFor(instanceKey)?.setDisplay("none");
    fadeTimers.delete(instanceKey);
    // Hand off focus only once the fade completes — not while the window is
    // still fading (parity with minimize's focus-in-onComplete + the close path).
    setMinimized(instanceKey, true);
  }, FADE_MS);
  fadeTimers.set(instanceKey, t);
}

export function showWindow(instanceKey: string): void {
  const e = entries.get(instanceKey);
  if (!e) return;
  const pending = fadeTimers.get(instanceKey);
  if (pending) { clearTimeout(pending); fadeTimers.delete(instanceKey); }
  handleFor(instanceKey)?.setDisplay("");
  handleFor(instanceKey)?.setOpacity("0");
  requestAnimationFrame(() => requestAnimationFrame(() => { handleFor(instanceKey)?.setOpacity("1"); }));
  setMinimized(instanceKey, false);
  activate(instanceKey);
}

/** Taskbar height used when maximizing so windows don't cover the bar. */
const TASKBAR_H_FOR_MAX = 28;

// Maximize / restore geometry — mirrors v1 js/window-manager/index.js
// toggleMaximize (called from taskbar context-menu Maximize/Unmaximize item).
// Geometry before maximize is saved on the entry so the WM owns the round-trip.
// The window.ts chrome-button handler manages its own closure-local `maximized`
// toggle on maximize-BUTTON click; this WM-level version is the seam for
// EXTERNAL callers (task-button context menu, keyboard shortcut).
export function maximizeWindow(instanceKey: string): void {
  const e = entries.get(instanceKey);
  if (!e || e.maximized) return;
  e.preMaxGeometry = handleFor(instanceKey)?.readGeometry();
  // v1 `.maximized` look (css/cb-window.css:385-390): fills the working area
  // (viewport minus the taskbar) with no drop shadow + no resize grip.
  handleFor(instanceKey)?.applyGeometry({
    left: "0px",
    top: "0px",
    width: `${window.innerWidth || 1024}px`,
    height: `${(window.innerHeight || 768) - TASKBAR_H_FOR_MAX}px`,
  });
  handleFor(instanceKey)?.setBoxShadow("none");
  handleFor(instanceKey)?.setGripVisible(false);
  e.maximized = true;
  emitChange();
}

export function unmaximizeWindow(instanceKey: string): void {
  const e = entries.get(instanceKey);
  if (!e || !e.maximized) return;
  if (e.preMaxGeometry) handleFor(instanceKey)?.applyGeometry(e.preMaxGeometry);
  handleFor(instanceKey)?.setBoxShadow("");
  handleFor(instanceKey)?.setGripVisible(true);
  e.maximized = false;
  emitChange();
}

/** Toggle maximize/unmaximize — used by the taskbar task-button context menu. */
export function toggleMaximize(instanceKey: string): void {
  const e = entries.get(instanceKey);
  if (!e) return;
  if (e.maximized) unmaximizeWindow(instanceKey);
  else maximizeWindow(instanceKey);
}

// ── Modal / sheet host registry ──────────────────────────────────────────
// A modal blocks interaction with its owner (full-screen modal) or with the
// window it's a sheet of. The registry tracks the active modal stack, bumps the
// modal's z, AND creates a SCRIM — a host-realm element that physically
// intercepts pointer events on whatever the modal covers (the whole viewport
// for a desktop modal, or the parent window's rect for a sheet). Without the
// scrim, `isBlockedByModal` only gated the WM's drag handler, so clicks / typing
// / chrome buttons on the window behind a "modal" stayed fully live — a
// click-through bypass of a confirm-style modal.
export interface ModalEntry {
  // Stable id of the modal surface (also the modal window's instanceKey, so the
  // pc-os/windows capability can bump its z + own its scrim by this key).
  id: string;
  // The window it's attached to as a sheet, or null for a desktop-level modal.
  parentKey: string | null;
  // Called with NO ARGS when the user mousedowns directly on the scrim.
  // Desktop modals only (parentKey null); sheet scrims do not dismiss.
  onDismiss?: () => void;
}

const modals: ModalEntry[] = [];
// Live modal scrims by id (desktop modals only). The scrim is an agnostic
// body-level float (scrim.tsx → renderer.mountInBody), NOT a platform service.
const scrims = new Map<string, { dispose: () => void }>();

export function pushModal(entry: ModalEntry): void {
  modals.push(entry);
  // Modals ride the modal band, above every window band. Leave a slot below
  // each modal for its scrim (×2 so scrim z = modalZ-1 never collides with a
  // lower modal's z).
  const z = Z.modal + modals.length * 2;
  handleFor(entry.id)?.setZ(z);
  // Scrim creation mounts a body-level float (needs a real document); the
  // headless bun test (no `document`) exercises only the registry/
  // `isBlockedByModal` bookkeeping, so guard on a real document being present.
  // Desktop modals (parentKey null) get a full-viewport scrim that dismisses on
  // a direct press. A SHEET (parentKey set) does NOT — the sheet host owns a
  // body-only dim that tracks the parent each frame (a scrim sizes once and
  // can't follow a parent drag).
  if (typeof document !== "undefined" && entry.parentKey === null) {
    scrims.set(entry.id, mountModalScrim(entry.id, z, entry.onDismiss));
  }
  emitChange();
}

export function popModal(id: string): void {
  // Tear the sheet glue down at close-START (before the window's close fade), so
  // the dim disappears + the parent slides back as the sheet fades — matching the
  // old dialog-controller order (detachSheet ran before closeWindow). No-op for a
  // desktop modal (no sheet teardown stored).
  tearDownSheet(id);
  const i = modals.findIndex((m) => m.id === id);
  if (i >= 0) {
    scrims.get(id)?.dispose();
    scrims.delete(id);
    modals.splice(i, 1);
  }
  emitChange();
}

export function topModal(): ModalEntry | null {
  return modals.length ? modals[modals.length - 1] : null;
}

// Is interaction with `instanceKey` blocked by an open modal? A desktop-level
// modal (parentKey null) blocks every window. A SHEET (parentKey set) does NOT
// block at the WM level — its parent stays draggable (so the sheet follows it)
// and the rest of the desktop stays usable; a sheet's modality is its parent
// BODY being inert (set by the sheet host), not a WM-wide block.
export function isBlockedByModal(_instanceKey: string): boolean {
  for (const m of modals) {
    if (m.parentKey === null) return true;
  }
  return false;
}

// ── Cluster reflow bridge ────────────────────────────────────────────────
// The carried js/window-clusters.js registers its reflowCluster(group) here at
// module load (one-way dependency: the clusters file imports THIS module, this
// module never statically imports the clusters file → no import cycle). The WM
// calls reflowCluster after a cluster member activates/moves.
let _reflowCluster: ((group: string) => void) | null = null;
export function registerReflowCluster(fn: (group: string) => void): void {
  _reflowCluster = fn;
}
export function reflowCluster(group: string): void {
  _reflowCluster?.(group);
}

// ── Drag bridge ──────────────────────────────────────────────────────────────
// The host-owned geometry + document listeners live in the pc-os/windows
// capability; this wires the DECISIONS back to it. A titlebar drag → activate the
// window (after a modal-block check), and each move → reflow its cluster. The
// capability hands these callbacks only a string key — never the el or event.
export function installDragHandlers(): void {
  dragHost().installDragBridge({
    shouldDrag: (key) => !isBlockedByModal(key),
    onActivate: (key) => activate(key),
    onMoved: (key) => {
      const e = entries.get(key);
      if (e?.group) reflowCluster(e.group);
    },
    onDropped: (key) => notifyGeometryChange(key),
  });
}

/** Read a window's committed geometry and hand it to the app's onGeometryChange.
 *  Shared by the drag-bridge drop and the realizer's resize-commit. */
export function notifyGeometryChange(instanceKey: string): void {
  const e = entries.get(instanceKey);
  if (!e?.onGeometryChange) return;
  const handle = handleFor(instanceKey);
  if (!handle) return;
  // Position from the inline style (what a restore writes back to style.left/top);
  // size from the laid-out rect (a window often sizes via its width prop / content,
  // not an inline style.width, so readGeometry's width/height can be empty).
  const g = handle.readGeometry();
  const r = handle.measure();
  e.onGeometryChange({
    x: parseFloat(g.left) || Math.round(r.left),
    y: parseFloat(g.top) || Math.round(r.top),
    w: Math.round(r.width),
    h: Math.round(r.height),
  });
}

// Test/reset hook (lets a future Playwright/unit harness reset module state).
export function _resetForTest(): void {
  entries.clear();
  handles.clear();
  for (const s of scrims.values()) s.dispose();
  scrims.clear();
  dragHost()._resetForTest();
  stack = [];
  activeKey = null;
  modals.length = 0;
  // Clear any cluster-reflow fn registered by an importing module (e.g. the
  // carried window-clusters.js, whose real reflow reads the DOM) so the WM
  // unit test is deterministic regardless of module-import order.
  _reflowCluster = null;
}
