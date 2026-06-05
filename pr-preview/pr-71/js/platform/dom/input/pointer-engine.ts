// Pointer engine (DOM target) — the host-owned drag-session source.
//
// A drag gesture a NO-DOM chrome compartment cannot run itself: it needs
// window-level pointermove/up listeners. All inputs/outputs are NUMBERS — NO DOM
// event, Element, Node, or host object crosses the membrane. The pc-os/pointer
// facade delegates here via activePlatform().input. HOST realm (DOM allowed).
//
// SES SAFETY: DragPoint + the cancel fn carry only scalars / void. The host-level
// PointerEvent's .target / .view / .currentTarget are consumed internally; none
// cross the seam. Higher-level gestures (rubber-band marquee) are composed ABOVE
// the platform from this drag source + inert widgets — see the Marquee widget
// (js/ui) the desktop drives; the platform paints no band of its own.
import type { DragPoint, DragOpts } from "/js/platform/contract/input.ts";

// ── Internal helpers ─────────────────────────────────────────────────────────

// Snap `v` to the nearest multiple of `snap`. If `snap` is 0 or negative, no-op.
function snapToGrid(v: number, snap: number): number {
  if (snap <= 0) return v;
  return Math.round(v / snap) * snap;
}

// Build a frozen DragPoint from raw coordinates + the gesture start position.
function makeDragPoint(
  x: number, y: number,
  startX: number, startY: number,
  snapPx: number,
): DragPoint {
  const sx = snapToGrid(x, snapPx);
  const sy = snapToGrid(y, snapPx);
  return Object.freeze({
    x: sx, y: sy,
    dx: sx - startX, dy: sy - startY,
    startX, startY,
  });
}

// Inert host window surface accessed via globalThis.* (the global pointer-event
// listeners a drag session needs). No DOM-lib type imported.
interface WindowHost {
  addEventListener(type: string, listener: (e: Event) => void, opts?: boolean | { capture?: boolean; once?: boolean; passive?: boolean }): void;
  removeEventListener(type: string, listener: (e: Event) => void, opts?: boolean | { capture?: boolean }): void;
}
// oxlint-disable-next-line typescript/consistent-type-assertions
const hostWindow = globalThis as unknown as WindowHost;

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Begin a pointer drag session. The chrome calls this from inside its existing
 * `onPointerDown` handler (which has already received the SynthEvent's numeric
 * clientX/clientY/pointerId — no raw PointerEvent is passed here).
 *
 * The host installs window-level `pointermove` / `pointerup` / `pointercancel`
 * listeners, applies the threshold and optional snap, and calls `onMove` with
 * a frozen {@link DragPoint} on each move. Returns a cancel function that tears
 * down the listeners without firing `onEnd`.
 */
export function beginDrag(opts: DragOpts): () => void {
  const {
    pointerId, startX, startY,
    thresholdPx = 3, snapPx = 0,
    onStart, onMove, onEnd, onCancel,
  } = opts;

  let started = false;
  let cancelled = false;

  function cancel(): void {
    if (cancelled) return;
    cancelled = true;
    hostWindow.removeEventListener("pointermove", onPointerMove);
    hostWindow.removeEventListener("pointerup", onPointerUp);
    hostWindow.removeEventListener("pointercancel", onPointerCancel);
  }

  function onPointerMove(e: Event): void {
    // oxlint-disable-next-line typescript/consistent-type-assertions
    const pe = e as PointerEvent;
    if (pe.pointerId !== undefined && pe.pointerId !== pointerId) return;
    const x = typeof pe.clientX === "number" ? pe.clientX : 0;
    const y = typeof pe.clientY === "number" ? pe.clientY : 0;
    const dist = Math.hypot(x - startX, y - startY);
    if (!started) {
      if (dist < thresholdPx) return;
      started = true;
      try {
        onStart?.(makeDragPoint(x, y, startX, startY, snapPx));
      } catch (err) {
        console.error("[pointer-engine] beginDrag onStart threw", err);
      }
    }
    try {
      onMove(makeDragPoint(x, y, startX, startY, snapPx));
    } catch (err) {
      console.error("[pointer-engine] beginDrag onMove threw", err);
    }
  }

  function onPointerUp(e: Event): void {
    // oxlint-disable-next-line typescript/consistent-type-assertions
    const pe = e as PointerEvent;
    if (pe.pointerId !== undefined && pe.pointerId !== pointerId) return;
    cancel();
    if (!started) return; // never exceeded threshold — treat as click, not drag
    const x = typeof pe.clientX === "number" ? pe.clientX : startX;
    const y = typeof pe.clientY === "number" ? pe.clientY : startY;
    try {
      onEnd(makeDragPoint(x, y, startX, startY, snapPx));
    } catch (err) {
      console.error("[pointer-engine] beginDrag onEnd threw", err);
    }
  }

  function onPointerCancel(e: Event): void {
    // oxlint-disable-next-line typescript/consistent-type-assertions
    const pe = e as PointerEvent;
    if (pe.pointerId !== undefined && pe.pointerId !== pointerId) return;
    cancel();
    try {
      onCancel?.();
    } catch (err) {
      console.error("[pointer-engine] beginDrag onCancel threw", err);
    }
  }

  hostWindow.addEventListener("pointermove", onPointerMove);
  hostWindow.addEventListener("pointerup", onPointerUp);
  hostWindow.addEventListener("pointercancel", onPointerCancel);

  return cancel;
}
