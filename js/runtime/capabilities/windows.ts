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

/** Test/reset hook — clears the key→el registry (mirrors the WM's _resetForTest). */
export function _resetForTest(): void {
  els.clear();
}
