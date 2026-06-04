// Pointer engine (DOM target) — host-owned drag-session + rubber-band marquee.
//
// Two gesture engines a NO-DOM chrome compartment cannot run itself (they need
// window-level pointermove/up listeners + getBoundingClientRect hit-testing).
// All inputs/outputs are NUMBERS or string ids — NO DOM event, Element, Node, or
// host object crosses the membrane. The pc-os/pointer facade delegates here via
// activePlatform().input. HOST realm (DOM allowed).
//
// SES SAFETY (preserved verbatim from the facade): DragPoint, MarqueeRect, and
// the cancel fn carry only scalars/void. The host-level PointerEvent's .target /
// .view / .currentTarget are consumed internally; none cross the seam.
// MarqueeTarget.rect is four plain numbers — the host coerces all four to
// Number() before use, so a malicious getter returning a host object is defanged.
import type { DragPoint, MarqueeRect, DragOpts, MarqueeOpts } from "/js/platform/contract/input.ts";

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

// Build a frozen MarqueeRect from two corner points.
function makeMarqueeRect(ax: number, ay: number, bx: number, by: number, snapPx: number): MarqueeRect {
  const x1 = snapToGrid(Math.min(ax, bx), snapPx);
  const y1 = snapToGrid(Math.min(ay, by), snapPx);
  const x2 = snapToGrid(Math.max(ax, bx), snapPx);
  const y2 = snapToGrid(Math.max(ay, by), snapPx);
  return Object.freeze({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
}

// Axis-aligned intersection test.
function rectsIntersect(
  r: MarqueeRect,
  left: number, top: number, right: number, bottom: number,
): boolean {
  return r.x < right && r.x + r.w > left && r.y < bottom && r.y + r.h > top;
}

// Local inert types for the host DOM surface accessed via globalThis.*.
interface HostElement {
  style: { cssText: string; left: string; top: string; width: string; height: string };
  parentNode: HostElement | null;
  removeChild(n: HostElement): void;
}
interface HostDocument {
  createElement(tag: string): HostElement;
  body?: { appendChild(n: HostElement): void; removeChild(n: HostElement): void };
}
interface WindowHost {
  addEventListener(type: string, listener: (e: Event) => void, opts?: boolean | { capture?: boolean; once?: boolean; passive?: boolean }): void;
  removeEventListener(type: string, listener: (e: Event) => void, opts?: boolean | { capture?: boolean }): void;
  document?: HostDocument;
}
// oxlint-disable-next-line typescript/consistent-type-assertions
const hostWindow = globalThis as unknown as WindowHost;

// ── Marquee visual band ───────────────────────────────────────────────────────
// The host paints a fixed-position rubberband div (the compartment supplies zero
// DOM). Styled inline so no emotion dependency is needed here.
//
// Returns null when the host document is absent (e.g. unit-test env), in which
// case the caller treats the marquee as visually invisible but still functional.
function createMarqueeBand(): { setRect(r: MarqueeRect): void; remove(): void } | null {
  const doc = hostWindow.document;
  if (!doc) return null;
  const el = doc.createElement("div");
  el.style.cssText =
    "position:fixed;pointer-events:none;z-index:900;" +
    "border:1px dashed rgb(var(--c-accent)/0.7);" +
    "background:rgb(var(--c-accent)/0.12);box-sizing:border-box;";
  doc.body?.appendChild(el);
  return {
    setRect(r: MarqueeRect): void {
      el.style.left = r.x + "px";
      el.style.top = r.y + "px";
      el.style.width = r.w + "px";
      el.style.height = r.h + "px";
    },
    remove(): void {
      if (el.parentNode) el.parentNode.removeChild(el);
    },
  };
}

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

/**
 * Begin a rubber-band marquee selection. The host runs the gesture loop,
 * paints the selection band, hit-tests against caller-supplied targets, and
 * calls `onUpdate(rect, hitIds)` per frame. Returns a cancel function.
 *
 * `opts.targets()` is called each tick to get the current target list. Each
 * {@link MarqueeTarget} carries only an id string + four plain numbers; the host
 * coerces all four fields to `Number()` before intersection, so a malicious
 * getter that returns a host object is defanged host-side.
 */
export function beginMarquee(opts: MarqueeOpts): () => void {
  const { startX, startY, thresholdPx = 3, snapPx = 0, targets, onUpdate, onEnd } = opts;

  let band: ReturnType<typeof createMarqueeBand> | null = null;
  let started = false;
  let cancelled = false;
  let lastHitIds: string[] = [];

  function cancel(): void {
    if (cancelled) return;
    cancelled = true;
    hostWindow.removeEventListener("pointermove", onPointerMove);
    hostWindow.removeEventListener("pointerup", onPointerUp);
    band?.remove();
    band = null;
  }

  function hitTest(rect: MarqueeRect): string[] {
    const ts = targets();
    const hits: string[] = [];
    for (const t of ts) {
      // Coerce to Number host-side so a malicious getter returning a host object
      // gets safely coerced to NaN (which passes no test), never stored raw.
      const left = Number(t.rect.left);
      const top = Number(t.rect.top);
      const right = Number(t.rect.right);
      const bottom = Number(t.rect.bottom);
      if (rectsIntersect(rect, left, top, right, bottom)) {
        hits.push(String(t.id));
      }
    }
    return hits;
  }

  function onPointerMove(e: Event): void {
    // oxlint-disable-next-line typescript/consistent-type-assertions
    const pe = e as PointerEvent;
    const x = typeof pe.clientX === "number" ? pe.clientX : 0;
    const y = typeof pe.clientY === "number" ? pe.clientY : 0;
    const dist = Math.hypot(x - startX, y - startY);
    if (!started) {
      if (dist < thresholdPx) return;
      started = true;
      band = createMarqueeBand();
    }
    const rect = makeMarqueeRect(startX, startY, x, y, snapPx);
    band?.setRect(rect);
    const hitIds = hitTest(rect);
    lastHitIds = hitIds;
    try {
      onUpdate(rect, hitIds);
    } catch (err) {
      console.error("[pointer-engine] beginMarquee onUpdate threw", err);
    }
  }

  function onPointerUp(): void {
    const finalHitIds = lastHitIds;
    cancel();
    try {
      onEnd(finalHitIds);
    } catch (err) {
      console.error("[pointer-engine] beginMarquee onEnd threw", err);
    }
  }

  hostWindow.addEventListener("pointermove", onPointerMove);
  hostWindow.addEventListener("pointerup", onPointerUp);

  return cancel;
}
