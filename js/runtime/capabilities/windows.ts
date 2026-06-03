// pc-os/windows — host capability for per-window DOM mechanics, keyed by the
// window's instanceKey.
//
// Stage 2 of the WM → compartment migration
// (docs/superpowers/wm-compartment-migration-plan.md): the window manager's
// decision logic calls these keyed ops instead of touching `el` directly, so a
// later stage can run that logic in a no-DOM compartment that consumes THIS
// capability through the module map — the el never crosses the membrane, only a
// string key + plain-number rects. The renderer's Window widget (the legitimate
// host-realm DOM owner) registers each realized frame here via register(key, el).
//
// Layered over the el-level primitives in
// js/runtime/chrome-host/window-manager/window-dom.ts: this module owns the
// key→el map and delegates each op to a primitive. Ops on an unregistered key
// no-op (the decision layer may reference a key whose frame was already torn
// down). HOST realm (DOM allowed under js/runtime/**).
import * as dom from "/js/runtime/chrome-host/window-manager/window-dom.ts";
import type { Geometry } from "/js/runtime/chrome-host/window-manager/window-dom.ts";

export type { Geometry };

const els = new Map<string, HTMLElement>();

/** Register a realized window frame under its instanceKey (renderer Window widget). */
export function register(key: string, el: HTMLElement): void {
  els.set(key, el);
}
/** Drop a window's frame from the registry (on unmount). */
export function unregister(key: string): void {
  els.delete(key);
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
 */
export function pushScrim(id: string, parentKey: string | null, z: number): void {
  const parentEl = parentKey ? (els.get(parentKey) ?? null) : null;
  const scrim = dom.createScrim(id, parentEl, z);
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
export interface DragBridge {
  shouldDrag(key: string): boolean;
  onActivate(key: string): void;
  onMoved(key: string): void;
}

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

// ── Minimize / restore FLIP (genie-to-taskbar) ──────────────────────────────
// v1 window-actions.js animateToTarget/animateFromTarget: minimize fades the
// window's contents (150ms) then transforms the frame (translate + scale) to its
// task button's rect (300ms) before display:none; restore reverses it (snap to
// the button, grow back over 300ms, fade contents in over 150ms). A key
// mid-animation is guarded so a rapid re-toggle is ignored.
const FADE_MS = 150;
const SHRINK_MS = 300;
const animating = new Set<string>();

// The visible content that fades while the frame morphs (v1 faded the title /
// chrome / body; v2's equivalents are the titlebar + body regions).
function fadeTargets(el: HTMLElement): HTMLElement[] {
  return [...el.querySelectorAll<HTMLElement>("[data-titlebar], [data-window-body]")];
}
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
 * Minimize with the genie-to-taskbar FLIP, then run onComplete. A window with no
 * task button (utility window) hides instantly. Re-entrant calls are ignored.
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
  const scale = r.width ? target.width / r.width : 0.1;
  const fades = fadeTargets(el);
  animating.add(key);
  for (const f of fades) { f.style.transition = `opacity ${FADE_MS}ms ease`; f.style.opacity = "0"; }
  setTimeout(() => {
    el.style.transformOrigin = "center";
    el.style.transition = `transform ${SHRINK_MS}ms ease`;
    void el.offsetHeight;
    el.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
    setTimeout(() => {
      dom.setDisplay(el, "none");
      el.style.transform = "";
      el.style.transition = "";
      el.style.transformOrigin = "";
      for (const f of fades) { f.style.opacity = ""; f.style.transition = ""; }
      animating.delete(key);
      onComplete();
    }, SHRINK_MS);
  }, FADE_MS);
}

/**
 * Restore with the reverse FLIP: show the window, snap it to its task button's
 * rect, then grow back to rest + fade contents in. With no task button it just
 * shows. Re-entrant calls are ignored.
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
  const scale = r.width ? target.width / r.width : 0.1;
  const fades = fadeTargets(el);
  animating.add(key);
  for (const f of fades) { f.style.transition = "none"; f.style.opacity = "0"; }
  el.style.transformOrigin = "center";
  el.style.transition = "none";
  el.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
  void el.offsetHeight;
  el.style.transition = `transform ${SHRINK_MS}ms ease`;
  el.style.transform = "";
  setTimeout(() => {
    for (const f of fades) { f.style.transition = `opacity ${FADE_MS}ms ease`; f.style.opacity = ""; }
    setTimeout(() => {
      el.style.transition = "";
      el.style.transform = "";
      el.style.transformOrigin = "";
      for (const f of fades) { f.style.transition = ""; }
      animating.delete(key);
    }, FADE_MS);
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
