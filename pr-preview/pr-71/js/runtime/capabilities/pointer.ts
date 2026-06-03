// pc-os/pointer — inert drag-session + rubber-band marquee, exposed to chrome
// compartments via the elevated SES module map.
//
// DESIGN GOAL: Two host-owned gesture engines a NO-DOM chrome compartment cannot
// run itself (they need window-level pointermove/up listeners +
// getBoundingClientRect hit-testing). All inputs/outputs are NUMBERS or string
// ids — NO DOM event, Element, Node, or host object crosses the membrane.
//
// The chrome's onPointerDown handler already receives a PROJECTED SynthEvent
// (from primitives-impl.ts:projectEvent, line 63) carrying numeric
// {clientX, clientY, pointerId, button, buttons}. The chrome passes those
// numbers here — the raw PointerEvent never reaches this module's callers.
//
// HOST REALM: window-level listeners are installed/removed host-side inside
// beginDrag/beginMarquee; they never live in the compartment. The host reads
// getBoundingClientRect from target-element BoxControllers the chrome already
// holds, and hands back PLAIN NUMBERS (MarqueeRect {x,y,w,h}).
//
// The pointer-capture path reuses BoxController.setPointerCapture (types.ts:170,
// impl primitives-impl.ts:223) — the compartment passes only a numeric pointerId,
// never an element. This cap lifts the gesture loop from _ref/desktop.tsx
// wireDrag (line 604) and wireMarquee (line 890) behind an inert facade.
//
// SES SAFETY: DragPoint, MarqueeRect, and the cancel fn carry only scalars/void.
// The host-level PointerEvent's `.target` / `.view` / `.currentTarget` are
// consumed internally; none cross the seam. MarqueeTarget.rect is four plain
// numbers (the chrome reads its own icon rects via the BoxController it holds,
// then passes them here as a plain object — the chrome never gives us a DOMRect
// or DOM node). The host coerces all four components to Number() before use.
//
// Host APIs are reached via `globalThis.*` to satisfy the DOM-ban lint (same
// convention as pc-os/theme / pc-os/storage).

// ── Inert data shapes ────────────────────────────────────────────────────────

/** Position + motion snapshot during a drag operation. All fields are numbers. */
export interface DragPoint {
  /** Current pointer position (CSS px, viewport origin). */
  readonly x: number;
  readonly y: number;
  /** Delta from start position (CSS px). */
  readonly dx: number;
  readonly dy: number;
  /** Position where the gesture began. */
  readonly startX: number;
  readonly startY: number;
}

/** Bounding rectangle of the active marquee selection band (CSS px). */
export interface MarqueeRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/**
 * A hit-test target for marquee selection.
 *
 * The chrome reads its own icon element rects via the BoxController it holds,
 * then passes plain {left,top,right,bottom} numbers here — the chrome never
 * gives a DOMRect or DOM Node. The host coerces all four fields to Number()
 * before storing, so a malicious getter returning a host object is defanged
 * before the intersection math runs.
 */
export interface MarqueeTarget {
  /** Opaque string id returned in the hit-set (e.g. the desktop-icon id). */
  id: string;
  /** Axis-aligned bounding rect in viewport coordinates (CSS px). */
  rect: { left: number; top: number; right: number; bottom: number };
}

/** Options for beginDrag. */
export interface DragOpts {
  /** Numeric pointerId from the SynthEvent the chrome's onPointerDown received. */
  pointerId: number;
  /** Starting position from the SynthEvent (CSS px). */
  startX: number;
  startY: number;
  /** Movement threshold before the drag fires onStart. Default 3. */
  thresholdPx?: number;
  /**
   * Optional snap grid (CSS px). When set the reported x/y snap to the nearest
   * cell boundary (mirrors v1 snapCell / _ref wireMarquee snapping).
   */
  snapPx?: number;
  /**
   * Called once the threshold is exceeded — before the first onMove. Use to
   * initiate visual drag chrome. Not called if the gesture is cancelled before
   * the threshold.
   */
  onStart?(p: DragPoint): void;
  /** Called for every pointermove after the threshold. */
  onMove(p: DragPoint): void;
  /** Called on pointerup. `p` is the final position. */
  onEnd(p: DragPoint): void;
  /** Called on pointercancel — treat as if the drag never happened. */
  onCancel?(): void;
}

/** Options for beginMarquee. */
export interface MarqueeOpts {
  startX: number;
  startY: number;
  /** Movement threshold before the marquee band appears. Default 3. */
  thresholdPx?: number;
  /** Snap grid for the marquee corners. Default off. */
  snapPx?: number;
  /**
   * Returns the current target list on each tick. Called host-side so the chrome
   * can supply icon rects it reads off its own BoxControllers.
   */
  targets(): MarqueeTarget[];
  /**
   * Called each pointermove with the current selection rect and hit ids. The
   * host paints the visual band; the chrome receives only numbers + id strings.
   */
  onUpdate(rect: MarqueeRect, hitIds: string[]): void;
  /** Called once on pointerup with the final hit id set. */
  onEnd(hitIds: string[]): void;
}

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
// These do not import from lib.dom — they name only what this file touches.
interface HostElement {
  style: { cssText: string; left: string; top: string; width: string; height: string };
  parentNode: HostElement | null;
  removeChild(n: HostElement): void;
}
interface HostDocument {
  createElement(tag: string): HostElement;
  body?: { appendChild(n: HostElement): void; removeChild(n: HostElement): void };
}
// Host window accessors via globalThis.* (DOM-ban lint compliant).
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
 *
 * The chrome should call `boxController.setPointerCapture(pointerId)` BEFORE
 * calling `beginDrag` so pointer events are routed to the gesture even if the
 * cursor leaves the element. Pointer capture uses the EXISTING BoxController
 * the chrome already holds (types.ts:170) — this function never touches a DOM
 * element directly.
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
    // Cast via bracket notation — no DOM-lib type in the exported signature.
    // These are standard PointerEvent/MouseEvent fields available at runtime.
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
        console.error("[pc-os/pointer] beginDrag onStart threw", err);
      }
    }
    try {
      onMove(makeDragPoint(x, y, startX, startY, snapPx));
    } catch (err) {
      console.error("[pc-os/pointer] beginDrag onMove threw", err);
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
      console.error("[pc-os/pointer] beginDrag onEnd threw", err);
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
      console.error("[pc-os/pointer] beginDrag onCancel threw", err);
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
 * {@link MarqueeTarget} carries only an id string + four plain numbers (the
 * chrome reads its icon rects off its own BoxControllers host-side and passes
 * plain {left,top,right,bottom} — no DOMRect or DOM node reaches this module).
 * The host coerces all four fields to `Number()` before intersection, so a
 * malicious getter that returns a host object is defanged host-side.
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
      console.error("[pc-os/pointer] beginMarquee onUpdate threw", err);
    }
  }

  function onPointerUp(): void {
    const finalHitIds = lastHitIds;
    cancel();
    try {
      onEnd(finalHitIds);
    } catch (err) {
      console.error("[pc-os/pointer] beginMarquee onEnd threw", err);
    }
  }

  hostWindow.addEventListener("pointermove", onPointerMove);
  hostWindow.addEventListener("pointerup", onPointerUp);

  return cancel;
}
