// pc-ui v2 window manager (host realm).
//
// Owns the cross-window state that no single Window widget can: the focus /
// activation stack, per-band z-order assignment, the activate/deactivate hook
// firing, the modal & sheet host registry, and the global host-realm
// composedPath() drag handlers (titlebar drags originate inside per-window
// shadow roots, so the document-level pointer handlers must walk composedPath()
// to find the owning Window — see CLAUDE.md §Shadow DOM).
//
// HOST REALM: this file lives under js/system/**, so DOM is permitted (the
// DOM-ban lint exempts it). App/widget code never imports this; the Window
// WIDGET impl (js/lib/pc-ui-dom/widgets/window.ts, Task 8 Step 3+) registers
// each realized window here and drives activation through `activate()`.
//
// Windows are keyed by their stable `instanceKey` (the v2 identity — matches
// the mountWindow instanceKey/singleton model), NOT by DOM element identity, so
// a window can be re-realized (re-mount) under the same key and keep its place
// in the stack. The pure ordering/banding math is in ./focus-stack.ts and is
// bun-tested there; this module is the DOM-coupled orchestration around it.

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

export { Z };
export type { WindowBand };

// What a Window widget registers. The element is the realized host node (the
// window root in the document); hooks fire on activation transitions. `group`
// ties cluster members together (carried clusters algorithm). Geometry flags
// pick the z-band.
export interface WindowEntry {
  instanceKey: string;
  el: HTMLElement;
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
  // App key-handler bridge: refreshed on activation (capture-phase shortcut
  // priority, Task 8 Step 5). Stored opaque; the Window widget owns wiring.
  keyHandler?: ((e: KeyboardEvent) => boolean) | null;
  // Programmatic close: the Window widget's own close() (runs onBeforeClose →
  // popModal → cluster cascade → unregister → el.remove → onClose). Stored so a
  // host-realm caller that only has the instanceKey (the dialog host, a Quit
  // action) can trigger the SAME teardown the × button does — see closeWindow().
  close?: () => void | Promise<void>;
  // Maximize state tracked here so toggleMaximize() can be called from the
  // taskbar context menu (Fixer 2 / task-button Maximize/Unmaximize item).
  maximized?: boolean;
  /** Geometry snapshot taken just before maximizing — restored on un-maximize. */
  preMaxGeometry?: { left: string; top: string; width: string; height: string };
  /** App registry id — set by boot.ts after mountWidget to enable appPath lookup. */
  appId?: string;
}

// ── Registry + stack state ─────────────────────────────────────────────────
const entries = new Map<string, WindowEntry>();
let stack: string[] = []; // instanceKeys, most-recently-active LAST
// The window that currently holds activation (received onActivate, no matching
// onDeactivate since). Tracked explicitly — NOT inferred from topMost(stack) —
// because after the active window closes/minimizes, the residual stack top has
// not yet received onActivate and must transition inactive→active.
let activeKey: string | null = null;
const zAlloc = createZAllocator();

// Bus topic emitted whenever the window set or activation changes; chrome
// (taskbar, dock) re-derives its state from listWindows(). Lazily resolved so
// this module stays importable headlessly (the test never triggers emits).
let emitChange: () => void = () => {};
export function setChangeNotifier(fn: () => void): void {
  emitChange = fn;
}

export function registerWindow(entry: WindowEntry): void {
  entries.set(entry.instanceKey, entry);
  emitChange();
}

export function unregisterWindow(instanceKey: string): void {
  const e = entries.get(instanceKey);
  if (!e) return;
  // Hand focus to the previous eligible window if this one is currently active.
  const wasActive = activeKey === instanceKey;
  // Clear the active-chrome attribute on the closing frame before it leaves the
  // registry (so a re-realized same-key window doesn't inherit a stale state).
  e.el.removeAttribute("data-active");
  entries.delete(instanceKey);
  stack = drop(stack, instanceKey);
  if (wasActive) {
    activeKey = null;
    const prev = pickPrevious(stack, isEligible, instanceKey);
    if (prev) activate(prev);
  }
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

// Eligibility for "the active window" / focusPrevious: must exist, be
// connected to the document, not minimized, and not sticky (stickies are a
// background band, never the focused window — matches v1).
function isEligible(key: string): boolean {
  const e = entries.get(key);
  if (!e) return false;
  if (e.minimized) return false;
  if (e.sticky) return false;
  return e.el.isConnected;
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
  for (const m of groupMembers(entry)) m.el.toggleAttribute("data-active", active);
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
  members.sort((a, b) => offsetLeft(a.el) + offsetTop(a.el) - (offsetLeft(b.el) + offsetTop(b.el)));
  for (const m of members) {
    assignZ(m);
    stack = raise(stack, m.instanceKey);
    // Activating a window clears any pending attention pulse — matches v1
    // js/window-manager/index.js:219-221 bringToFront attention removal.
    if (m.el.hasAttribute("attention")) m.el.removeAttribute("attention");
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
    }
  }
  activeKey = instanceKey;
  setActiveAttr(entry, true);
  entry.onActivate?.();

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
  const band: WindowBand = bandOf(entry);
  entry.el.style.zIndex = String(zAlloc.next(band));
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

// Minimize / restore a window by key — the display toggle the titlebar minimize
// button does, hoisted here so the taskbar's task buttons drive the SAME path
// (a task-button click on the active window minimizes it; on a minimized or
// background window, restores + focuses it). minimizeWindow hides the frame +
// marks it minimized (setMinimized hands focus to the previous window);
// restoreWindow re-shows it, clears minimized, and activates it.
export function minimizeWindow(instanceKey: string): void {
  const e = entries.get(instanceKey);
  if (!e) return;
  e.el.style.display = "none";
  setMinimized(instanceKey, true);
}
export function restoreWindow(instanceKey: string): void {
  const e = entries.get(instanceKey);
  if (!e) return;
  e.el.style.display = "";
  setMinimized(instanceKey, false);
  activate(instanceKey);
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
  e.el.style.opacity = "0";
  const t = setTimeout(() => {
    e.el.style.display = "none";
    fadeTimers.delete(instanceKey);
  }, FADE_MS);
  fadeTimers.set(instanceKey, t);
  setMinimized(instanceKey, true);
}

export function showWindow(instanceKey: string): void {
  const e = entries.get(instanceKey);
  if (!e) return;
  const pending = fadeTimers.get(instanceKey);
  if (pending) { clearTimeout(pending); fadeTimers.delete(instanceKey); }
  e.el.style.display = "";
  e.el.style.opacity = "0";
  requestAnimationFrame(() => requestAnimationFrame(() => { e.el.style.opacity = "1"; }));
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
  e.preMaxGeometry = {
    left: e.el.style.left,
    top: e.el.style.top,
    width: e.el.style.width,
    height: e.el.style.height,
  };
  e.el.style.left = "0px";
  e.el.style.top = "0px";
  e.el.style.width = `${window.innerWidth || 1024}px`;
  e.el.style.height = `${(window.innerHeight || 768) - TASKBAR_H_FOR_MAX}px`;
  // v1 `.maximized` look (css/cb-window.css:385-390): no drop shadow, no resize
  // grip — the window fills the working area edge-to-edge.
  e.el.style.boxShadow = "none";
  setResizeGripVisible(e.el, false);
  e.maximized = true;
  emitChange();
}

export function unmaximizeWindow(instanceKey: string): void {
  const e = entries.get(instanceKey);
  if (!e || !e.maximized) return;
  if (e.preMaxGeometry) Object.assign(e.el.style, e.preMaxGeometry);
  e.el.style.boxShadow = "";
  setResizeGripVisible(e.el, true);
  e.maximized = false;
  emitChange();
}

// Show/hide a window's resize grip — hidden while maximized (v1 hides cb-resize
// on `.maximized`).
function setResizeGripVisible(el: HTMLElement, visible: boolean): void {
  const grip = el.querySelector("[data-wm-resize]");
  if (grip instanceof HTMLElement) grip.style.display = visible ? "" : "none";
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
  // Stable id of the modal surface.
  id: string;
  // The window it's attached to as a sheet, or null for a desktop-level modal.
  parentKey: string | null;
  // Bumped z so the modal paints above its parent / the window layer.
  el: HTMLElement;
  // The scrim element created on push, removed on pop (host-owned).
  scrim?: HTMLElement;
}

const modals: ModalEntry[] = [];

// Build the pointer-intercepting scrim for a modal. Desktop modal (parentKey
// null) → fixed full-viewport. Sheet → absolutely positioned over its parent
// window's current rect. The scrim sits one z below its own modal (above the
// previous modal / the window layer) so it traps everything beneath the modal
// without occluding the modal surface itself.
function makeScrim(entry: ModalEntry, z: number): HTMLElement {
  const scrim = document.createElement("div");
  scrim.setAttribute("data-modal-scrim", entry.id);
  scrim.style.zIndex = String(z - 1);
  // Block interaction: catch + swallow pointer events so they never reach the
  // window behind. cursor:not-allowed signals the block (via the cursor var, not
  // a bare keyword — CLAUDE.md).
  // Modal scrim background (v1 css/cb-dialog.css `.cb-modal-host::backdrop`:
  //   background: rgba(0,0,0,0.35); opacity:0 → .open::backdrop { opacity:1 }).
  // In v2 the scrim is a plain div (not a native ::backdrop), so we apply the
  // same dark background + opacity fade-in directly on the element.
  scrim.style.cursor = "var(--cursor-not-allowed)";
  scrim.style.position = "fixed";
  scrim.style.background = "rgba(0, 0, 0, 0.35)";
  scrim.style.opacity = "0";
  scrim.style.transition = "opacity 120ms ease-out";
  const parent = entry.parentKey ? entries.get(entry.parentKey)?.el : null;
  if (parent) {
    // Cover the parent window's rect. getBoundingClientRect can read 0×0 when
    // the parent isn't laid out yet (the sheet's _mount fires synchronously,
    // pre-paint), so position from the parent's INLINE geometry (applyGeometry
    // sets left/top/width/height synchronously) and refine from the live rect on
    // the next frame once layout has settled. A sheet blocks its parent dragging,
    // so the rect won't move after that.
    const sizeToParent = (): void => {
      const r = parent.getBoundingClientRect();
      const left = r.width ? r.left : parseFloat(parent.style.left) || 0;
      const top = r.height ? r.top : parseFloat(parent.style.top) || 0;
      const width = r.width || parseFloat(parent.style.width) || 0;
      const height = r.height || parseFloat(parent.style.height) || 0;
      scrim.style.left = `${left}px`;
      scrim.style.top = `${top}px`;
      scrim.style.width = `${width}px`;
      scrim.style.height = `${height}px`;
    };
    sizeToParent();
    requestAnimationFrame(sizeToParent);
  } else {
    scrim.style.inset = "0";
  }
  // Stop every interaction class from reaching beneath the scrim. pointerdown
  // (capture) + click handle the common cases; the scrim being opaque to hit
  // testing already blocks hover/drag on covered windows.
  const swallow = (e: Event): void => {
    e.preventDefault();
    e.stopPropagation();
  };
  scrim.addEventListener("pointerdown", swallow, true);
  scrim.addEventListener("mousedown", swallow, true);
  scrim.addEventListener("click", swallow, true);
  return scrim;
}

export function pushModal(entry: ModalEntry): void {
  modals.push(entry);
  // Modals ride the modal band, above every window band. Leave a slot below
  // each modal for its scrim (×2 so scrim z = modalZ-1 never collides with a
  // lower modal's z).
  const z = Z.modal + modals.length * 2;
  entry.el.style.zIndex = String(z);
  // Scrim creation is DOM-coupled; the headless bun test (fakeEl, no `document`)
  // exercises only the registry/`isBlockedByModal` bookkeeping, so guard on a
  // real document being present.
  if (typeof document !== "undefined") {
    const scrim = makeScrim(entry, z);
    entry.scrim = scrim;
    document.body.appendChild(scrim);
    // Fade-in: opacity starts at 0 (set in makeScrim); trigger the transition
    // on the next frame so the browser picks up the initial state first.
    requestAnimationFrame(() => { scrim.style.opacity = "1"; });
  }
  emitChange();
}

export function popModal(id: string): void {
  const i = modals.findIndex((m) => m.id === id);
  if (i >= 0) {
    modals[i].scrim?.remove();
    modals.splice(i, 1);
  }
  emitChange();
}

export function topModal(): ModalEntry | null {
  return modals.length ? modals[modals.length - 1] : null;
}

// Is interaction with `instanceKey` blocked by an open modal? A desktop-level
// modal (parentKey null) blocks everything; a sheet blocks only its parent
// window (and is itself never blocked).
export function isBlockedByModal(instanceKey: string): boolean {
  for (const m of modals) {
    if (m.parentKey === null) return true;
    if (m.parentKey === instanceKey) return true;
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

// ── Global composedPath() drag handlers (host realm, ~30 LOC) ──────────────
// Titlebar drags originate INSIDE a per-window shadow root, so a document-level
// pointer listener sees the shadow HOST as `e.target` (retargeting). We walk
// e.composedPath() to find the real element carrying the drag intent — a node
// tagged with data-wm-drag="<instanceKey>" (the titlebar, or the whole window
// when dragAnywhere is set). The Window widget impl stamps that attribute; this
// installs the one shared listener set that moves the matched window's cluster
// subtree. Snapping to the CELL grid and cluster re-attach detection are the
// Window widget's job (Task 8 Step 4/6) — this is the host-side plumbing seam.
interface DragState {
  entry: WindowEntry;
  startX: number;
  startY: number;
  originLeft: number;
  originTop: number;
}
let drag: DragState | null = null;

// Interactive elements that must keep their own pointer behavior (text
// selection, focus, click) even when they live inside a dragAnywhere frame.
const INTERACTIVE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT", "BUTTON", "A", "OPTION", "LABEL"]);

// Walk composedPath() OUTWARD (target → root). Return the first data-wm-drag
// key found — UNLESS a closer node is an interactive control / marked
// [data-no-drag], in which case the gesture belongs to that control, not the
// window drag (matters for dragAnywhere, where the whole frame is a drag
// surface but its inputs/buttons must still work).
function dragKeyFromPath(path: EventTarget[]): string | null {
  for (const node of path) {
    if (!(node instanceof HTMLElement)) continue;
    if (INTERACTIVE_TAGS.has(node.tagName) || node.dataset.noDrag != null) return null;
    if (node.dataset.wmDrag) return node.dataset.wmDrag;
  }
  return null;
}

function onPointerDown(e: PointerEvent): void {
  if (e.button !== 0) return;
  const key = dragKeyFromPath(e.composedPath());
  if (!key) return;
  const entry = entries.get(key);
  if (!entry || isBlockedByModal(key)) return;
  activate(key);
  drag = {
    entry,
    startX: e.clientX,
    startY: e.clientY,
    originLeft: parseFloat(entry.el.style.left) || 0,
    originTop: parseFloat(entry.el.style.top) || 0,
  };
}

function onPointerMove(e: PointerEvent): void {
  if (!drag) return;
  const dx = e.clientX - drag.startX;
  const dy = e.clientY - drag.startY;
  drag.entry.el.style.left = drag.originLeft + dx + "px";
  drag.entry.el.style.top = drag.originTop + dy + "px";
  if (drag.entry.group) reflowCluster(drag.entry.group);
}

function onPointerUp(): void {
  drag = null;
}

let installed = false;
// Install the shared document-level drag listeners. Called once by boot; idempotent.
export function installDragHandlers(doc: Document): void {
  if (installed) return;
  installed = true;
  doc.addEventListener("pointerdown", onPointerDown, true);
  doc.addEventListener("pointermove", onPointerMove, true);
  doc.addEventListener("pointerup", onPointerUp, true);
}

// Test/reset hook (lets a future Playwright/unit harness reset module state).
export function _resetForTest(): void {
  entries.clear();
  stack = [];
  activeKey = null;
  for (const m of modals) m.scrim?.remove();
  modals.length = 0;
  drag = null;
  // Clear any cluster-reflow fn registered by an importing module (e.g. the
  // carried window-clusters.js, whose real reflow reads the DOM) so the WM
  // unit test is deterministic regardless of module-import order.
  _reflowCluster = null;
}

// Small geometry readers (kept here, not in the pure module — they read live
// layout). Fall back to inline style when offset* is 0 (display:none window).
function offsetLeft(el: HTMLElement): number {
  return el.offsetLeft || parseFloat(el.style.left) || 0;
}
function offsetTop(el: HTMLElement): number {
  return el.offsetTop || parseFloat(el.style.top) || 0;
}
