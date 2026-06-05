// The residual windowing SERVICE — the SHARED, not-per-window host concerns the
// window-manager policy still needs from the platform: the key→el registry (so
// the drag hit-test + hostEl callers can resolve a frame) and the document-level
// drag hit-test. Per-window control (z/active/geometry/measure/minimize/…) is NOT
// here — realizing a Window yields a WindowHandle for that (see
// window-dom.makeWindowHandle); the WM holds the handles. The modal scrim is NOT
// here either — it's an agnostic body-level float (js/runtime/chrome-host/
// scrim.tsx → renderer.mountInBody). HOST realm (DOM allowed). Geometry +
// DragBridge are contract types.
import * as dom from "./window-dom.ts";
import type { Geometry, DragBridge } from "/js/platform/contract/windowing.ts";

export type { Geometry, DragBridge };

const els = new Map<string, HTMLElement>();

/** Register a realized window frame under its instanceKey (the Window realizer). */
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


// ── Drag hit-test bridge (SDL_SetWindowHitTest analogue) ─────────────────────
// The host owns the document-level pointer listeners + the drag GEOMETRY (a
// titlebar drag originates inside a per-window shadow root, so we walk
// composedPath() for the [data-wm-drag] key — the attr-driven hit-test). Only
// DECISIONS cross back to the window manager — via callbacks that receive a
// string key, never the el/event:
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
/** Install the shared document-level drag listeners (once). Idempotent. The DOM
 *  target attaches to its own `document` (host realm) — no Document is passed in,
 *  so the contract carries no DOM type. */
export function installDragBridge(b: DragBridge): void {
  bridge = b;
  if (dragInstalled) return;
  dragInstalled = true;
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("pointermove", onPointerMove, true);
  document.addEventListener("pointerup", onPointerUp, true);
}

/** Test/reset hook — clears the key→el registry + in-flight drag. */
export function _resetForTest(): void {
  els.clear();
  drag = null;
}
