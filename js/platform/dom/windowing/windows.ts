// The WindowingHost DOM impl — per-window DOM mechanics keyed by instanceKey.
// Layered over the el-level primitives in ./window-dom.ts: this module owns the
// key→el map and delegates each op to a primitive. Ops on an unregistered key
// no-op (the decision layer may reference a key whose frame was already torn
// down). HOST realm (DOM allowed). Geometry + DragBridge are the contract's types.
import * as dom from "./window-dom.ts";
import type { Geometry, DragBridge } from "/js/platform/contract/windowing.ts";

export type { Geometry, DragBridge };

const els = new Map<string, HTMLElement>();

/** Register a realized window frame under its instanceKey (renderer Window widget). */
export function register(key: string, el: HTMLElement): void {
  els.set(key, el);
}
/** Drop a window's frame from the registry (on unmount). */
export function unregister(key: string): void {
  els.delete(key);
}

/**
 * The realized frame element for a window, or null if not registered. The ONE
 * place the host element is handed back out — for host-realm callers (launchApp's
 * return, sheet positioning) that legitimately need the node. The WM policy
 * struct (WindowEntry) does NOT hold it; el lives here, keyed by instanceKey.
 */
export function hostEl(key: string): HTMLElement | null {
  return els.get(key) ?? null;
}

// ── Keyed DOM ops (no-op when the key isn't registered) ──────────────────────
export function setZ(key: string, z: number): void {
  const el = els.get(key);
  if (el) dom.applyZ(el, z);
}
export function setActive(key: string, active: boolean): void {
  const el = els.get(key);
  if (el) dom.setActiveAttr(el, active);
}
export function clearActive(key: string): void {
  const el = els.get(key);
  if (el) dom.clearActiveAttr(el);
}
export function hasAttention(key: string): boolean {
  const el = els.get(key);
  return el ? dom.hasAttention(el) : false;
}
export function setAttention(key: string): void {
  const el = els.get(key);
  if (el) dom.setAttention(el);
}
export function clearAttention(key: string): void {
  const el = els.get(key);
  if (el) dom.clearAttention(el);
}
export function setDisplay(key: string, value: string): void {
  const el = els.get(key);
  if (el) dom.setDisplay(el, value);
}
export function setOpacity(key: string, value: string): void {
  const el = els.get(key);
  if (el) dom.setOpacity(el, value);
}
export function setBoxShadow(key: string, value: string): void {
  const el = els.get(key);
  if (el) dom.setBoxShadow(el, value);
}
export function readGeometry(key: string): Geometry | null {
  const el = els.get(key);
  return el ? dom.readGeometry(el) : null;
}
export function applyGeometry(key: string, geo: Partial<Geometry>): void {
  const el = els.get(key);
  if (el) dom.applyGeometry(el, geo);
}
/**
 * Animate a window's left/top to `pos` over `durationMs` (WM-owned geometry
 * write — the sheet host uses this to slide a parent into place, never a direct
 * parentEl.style write). Plain scalars in, void out.
 */
export function slideWindowTo(key: string, pos: { left: number; top: number }, durationMs: number): void {
  const el = els.get(key);
  if (el) dom.slideTo(el, pos.left, pos.top, durationMs);
}
export function setGripVisible(key: string, visible: boolean): void {
  const el = els.get(key);
  if (el) dom.setGripVisible(el, visible);
}
export function isConnected(key: string): boolean {
  const el = els.get(key);
  return el ? dom.isConnected(el) : false;
}
export function offsetLeft(key: string): number {
  const el = els.get(key);
  return el ? dom.offsetLeft(el) : 0;
}
export function offsetTop(key: string): number {
  const el = els.get(key);
  return el ? dom.offsetTop(el) : 0;
}

// ── Modal scrim (keyed by modal id) ──────────────────────────────────────────
const scrims = new Map<string, HTMLElement>();

/**
 * Create + mount the pointer-blocking scrim for a modal. `parentKey` null →
 * full-viewport (desktop modal); else it covers the parent window's rect.
 * `onDismiss` (optional, desktop modals only): called with NO ARGS when the
 * user mousedowns directly on the scrim — cancels the dialog (v1 parity).
 */
export function pushScrim(
  id: string,
  parentKey: string | null,
  z: number,
  onDismiss?: () => void,
): void {
  const parentEl = parentKey ? (els.get(parentKey) ?? null) : null;
  const scrim = dom.createScrim(id, parentEl, z, onDismiss);
  scrims.set(id, scrim);
  dom.mountScrim(scrim);
}
/** Remove a modal's scrim. */
export function popScrim(id: string): void {
  const s = scrims.get(id);
  if (s) {
    dom.removeScrim(s);
    scrims.delete(id);
  }
}

// ── Drag bridge ──────────────────────────────────────────────────────────────
// The host owns the document-level pointer listeners + the drag GEOMETRY (a
// titlebar drag originates inside a per-window shadow root, so we walk
// composedPath() for the [data-wm-drag] key). Only DECISIONS cross back to the
// window manager — via callbacks that receive a string key, never the el/event:
//   shouldDrag(key) → may this window start dragging? (← !isBlockedByModal)
//   onActivate(key) → raise it (← activate)
//   onMoved(key)    → it moved (← reflow its cluster if grouped)
// (DragBridge is the contract's decision interface, imported above.)

// Interactive elements keep their own pointer behaviour even inside a
// dragAnywhere frame (text selection, focus, click).
const INTERACTIVE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT", "BUTTON", "A", "OPTION", "LABEL"]);

// Walk composedPath() outward; return the first data-wm-drag key — unless a
// closer node is an interactive control / [data-no-drag] (the gesture belongs to
// that control, not the window drag).
function dragKeyFromPath(path: EventTarget[]): string | null {
  for (const node of path) {
    if (!(node instanceof HTMLElement)) continue;
    if (INTERACTIVE_TAGS.has(node.tagName) || node.dataset.noDrag != null) return null;
    if (node.dataset.wmDrag) return node.dataset.wmDrag;
  }
  return null;
}

interface DragState {
  key: string;
  startX: number;
  startY: number;
  originLeft: number;
  originTop: number;
}
let drag: DragState | null = null;
let bridge: DragBridge | null = null;

function onPointerDown(e: PointerEvent): void {
  if (e.button !== 0 || !bridge) return;
  const key = dragKeyFromPath(e.composedPath());
  if (!key) return;
  const el = els.get(key);
  if (!el || !bridge.shouldDrag(key)) return;
  bridge.onActivate(key);
  drag = { key, startX: e.clientX, startY: e.clientY, originLeft: dom.styleLeft(el), originTop: dom.styleTop(el) };
}

function onPointerMove(e: PointerEvent): void {
  if (!drag) return;
  const el = els.get(drag.key);
  if (!el) return;
  const dx = e.clientX - drag.startX;
  const dy = e.clientY - drag.startY;
  dom.applyGeometry(el, { left: drag.originLeft + dx + "px", top: drag.originTop + dy + "px" });
  bridge?.onMoved(drag.key);
}

function onPointerUp(): void {
  drag = null;
}

let dragInstalled = false;
/** Install the shared document-level drag listeners (once). Idempotent. */
export function installDragBridge(b: DragBridge, doc: Document): void {
  bridge = b;
  if (dragInstalled) return;
  dragInstalled = true;
  doc.addEventListener("pointerdown", onPointerDown, true);
  doc.addEventListener("pointermove", onPointerMove, true);
  doc.addEventListener("pointerup", onPointerUp, true);
}

// ── Minimize / restore (scale-to-taskbar) ──────────────────────────────────
// The window scales toward its task button's rect via a composited CSS transform
// (translate + scale): the WHOLE window — contents included — shrinks as one
// layer with NO opacity fade and NO layout reflow (a transform never triggers
// layout, unlike an animated width/height). Minimize scales down then hides;
// restore starts scaled at the button and grows back to rest. A key
// mid-animation is guarded so a rapid re-toggle is ignored.
const SHRINK_MS = 300;
const animating = new Set<string>();

function taskButtonRect(key: string): DOMRect | null {
  if (typeof document === "undefined") return null;
  const btn = document.querySelector(`[data-task-button="${key}"]`);
  return btn instanceof HTMLElement ? btn.getBoundingClientRect() : null;
}

/** Is a minimize/restore FLIP currently in flight for this key? */
export function isAnimating(key: string): boolean {
  return animating.has(key);
}

/**
 * Minimize by collapsing the window into its task button, then hide. The whole
 * window (contents visible) shrinks via a composited transform — no fade, no
 * layout reflow. The scale matches the button's FULL footprint (both axes), so
 * the window lands ON the button rather than stopping short as a button-width
 * but full-height box; the post-morph hide is then imperceptible. A window with
 * no task button (utility window) hides instantly. Re-entrant calls are ignored.
 * onComplete runs after the morph.
 */
export function minimizeToTaskbar(key: string, onComplete: () => void): void {
  const el = els.get(key);
  if (!el || animating.has(key)) return;
  const target = taskButtonRect(key);
  if (!target) {
    dom.setDisplay(el, "none");
    onComplete();
    return;
  }
  const r = el.getBoundingClientRect();
  const dx = target.left + target.width / 2 - (r.left + r.width / 2);
  const dy = target.top + target.height / 2 - (r.top + r.height / 2);
  const scaleX = r.width ? target.width / r.width : 0.1;
  const scaleY = r.height ? target.height / r.height : 0.1;
  animating.add(key);
  el.style.transformOrigin = "center";
  el.style.transition = `transform ${SHRINK_MS}ms ease`;
  void el.offsetHeight;
  el.style.transform = `translate(${dx}px, ${dy}px) scale(${scaleX}, ${scaleY})`;
  setTimeout(() => {
    dom.setDisplay(el, "none");
    el.style.transform = "";
    el.style.transition = "";
    el.style.transformOrigin = "";
    animating.delete(key);
    onComplete();
  }, SHRINK_MS);
}

/**
 * Restore by starting the window collapsed at its task button (matching the
 * minimize end-state — full button footprint, both axes), then growing it back
 * to rest (contents visible throughout — no fade, no reflow). With no task
 * button it just shows. Re-entrant calls are ignored.
 */
export function restoreFromTaskbar(key: string): void {
  const el = els.get(key);
  if (!el || animating.has(key)) return;
  dom.setDisplay(el, "");
  const target = taskButtonRect(key);
  if (!target) return;
  const r = el.getBoundingClientRect();
  const dx = target.left + target.width / 2 - (r.left + r.width / 2);
  const dy = target.top + target.height / 2 - (r.top + r.height / 2);
  const scaleX = r.width ? target.width / r.width : 0.1;
  const scaleY = r.height ? target.height / r.height : 0.1;
  animating.add(key);
  el.style.transformOrigin = "center";
  el.style.transition = "none";
  el.style.transform = `translate(${dx}px, ${dy}px) scale(${scaleX}, ${scaleY})`;
  void el.offsetHeight;
  el.style.transition = `transform ${SHRINK_MS}ms ease`;
  el.style.transform = "";
  setTimeout(() => {
    el.style.transition = "";
    el.style.transform = "";
    el.style.transformOrigin = "";
    animating.delete(key);
  }, SHRINK_MS);
}

/** Test/reset hook — clears the key→el registry, scrims, in-flight drag + anim. */
export function _resetForTest(): void {
  els.clear();
  for (const s of scrims.values()) dom.removeScrim(s);
  scrims.clear();
  drag = null;
  animating.clear();
}
