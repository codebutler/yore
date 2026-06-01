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
  // If it was the active window, hand focus to the previous eligible one
  // before dropping it from the stack.
  const wasActive = activeKey === instanceKey;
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

// ── Activation ──────────────────────────────────────────────────────────────
// activate() raises a window (and its whole cluster group) to the top of the
// focus stack, assigns fresh z within each member's band, fires
// onDeactivate on the previously-active window and onActivate on the new one,
// and reflows the cluster so co-activated members stay stacked correctly.
export function activate(instanceKey: string): void {
  const entry = entries.get(instanceKey);
  if (!entry) return;

  const prevActive = activeKey;
  if (prevActive === instanceKey) {
    // Already active: still re-raise z (a repeat click should bring it over a
    // sibling that was raised in the meantime) but skip the hook churn.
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
  }

  // Fire deactivate on the previously-active (if it isn't part of this group),
  // then activate on the clicked window.
  if (prevActive && prevActive !== instanceKey) {
    const prevEntry = entries.get(prevActive);
    if (prevEntry && !members.includes(prevEntry)) prevEntry.onDeactivate?.();
  }
  activeKey = instanceKey;
  entry.onActivate?.();

  // Co-activated cluster members reflow so they stay snapped together.
  if (entry.group) reflowCluster(entry.group);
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
  // (covers the case where activeKey was cleared but a window is still up).
  if (activeKey && isEligible(activeKey)) return entries.get(activeKey) ?? null;
  const key = topMost(stack, isEligible);
  return key ? (entries.get(key) ?? null) : null;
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
    e.onDeactivate?.();
    const prev = pickPrevious(stack, isEligible, instanceKey);
    if (prev) activate(prev);
  }
  emitChange();
}

// ── Modal / sheet host registry ──────────────────────────────────────────
// A modal blocks interaction with its owner (full-screen modal) or with the
// window it's a sheet of. The registry tracks the active modal stack so the
// orchestrator can render a scrim and gate pointer/keyboard routing. The
// scrim DOM is owned by the Window/Dialog widget impls; this is the bookkeeping
// + the "is X blocked?" query.
export interface ModalEntry {
  // Stable id of the modal surface.
  id: string;
  // The window it's attached to as a sheet, or null for a desktop-level modal.
  parentKey: string | null;
  // Bumped z so the modal paints above its parent / the window layer.
  el: HTMLElement;
}

const modals: ModalEntry[] = [];

export function pushModal(entry: ModalEntry): void {
  modals.push(entry);
  // Modals ride the modal band, above every window band.
  entry.el.style.zIndex = String(Z.modal + modals.length);
  emitChange();
}

export function popModal(id: string): void {
  const i = modals.findIndex((m) => m.id === id);
  if (i >= 0) modals.splice(i, 1);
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

function dragKeyFromPath(path: EventTarget[]): string | null {
  for (const node of path) {
    if (node instanceof HTMLElement && node.dataset.wmDrag) return node.dataset.wmDrag;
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
