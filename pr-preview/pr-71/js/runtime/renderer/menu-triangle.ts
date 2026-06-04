// Safe-zone triangle for submenu flyouts — pure math, no DOM.
//
// When a submenu flyout opens, the host records the flyout's near-edge rect
// and the cursor position at open time. Subsequent pointerenter events on
// sibling rows call safeOpen() — if the cursor is still sweeping toward the
// open flyout (inside the triangle), the action is deferred ~300ms rather than
// firing immediately, so a diagonal cursor move toward the submenu doesn't yank
// it away (v1 legacy/menu-triangle.js).
//
// API:
//   beginSafeZone({ submenuRect, parentMenuRect, cursorX, cursorY, side? })
//   endSafeZone()
//   safeOpen(cursorX, cursorY, action, opts?)
//   cancelPending()
//
// No DOM imports at module scope — this file is headless-testable under bun.

// Point type used only within this module.
interface Point {
  x: number;
  y: number;
}

// Rect (plain numbers — callers extract from getBoundingClientRect).
export interface TriangleRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface BeginSafeZoneOpts {
  /** The flyout's measured bounding rect (plain numbers, host extracts them). */
  submenuRect: TriangleRect;
  /** The parent menu panel's measured bounding rect. */
  parentMenuRect: TriangleRect;
  /** Cursor X at the moment the flyout opened. */
  cursorX: number;
  /** Cursor Y at the moment the flyout opened. */
  cursorY: number;
  /** Which side the flyout opened on. Defaults to 'right'. */
  side?: "right" | "left";
}

// Active safe zone state. Null when no flyout is open.
interface SafeZoneState {
  origin: Point;
  a: Point;
  b: Point;
}

let active: SafeZoneState | null = null;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;

// pointInTriangle: returns true when point p is inside or on the boundary of
// triangle (a, b, c) using the sign method (v1 menu-triangle.js verbatim).
export function pointInTriangle(p: Point, a: Point, b: Point, c: Point): boolean {
  const sign = (p1: Point, p2: Point, p3: Point): number =>
    (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y);
  const d1 = sign(p, a, b);
  const d2 = sign(p, b, c);
  const d3 = sign(p, c, a);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

// Record the flyout's geometry and the cursor position at open time.
// The triangle is formed by: origin (cursor at open), and the flyout's
// near-edge top + bottom corners (left edge for right-side flyouts).
export function beginSafeZone(opts: BeginSafeZoneOpts): void {
  endSafeZone();
  const { submenuRect, cursorX, cursorY, side = "right" } = opts;
  const edgeX = side === "right" ? submenuRect.left : submenuRect.right;
  active = {
    origin: { x: cursorX, y: cursorY },
    a: { x: edgeX, y: submenuRect.top },
    b: { x: edgeX, y: submenuRect.bottom },
  };
}

// Clear the active safe zone and cancel any pending deferred action.
export function endSafeZone(): void {
  if (pendingTimer !== null) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  active = null;
}

export interface SafeOpenOpts {
  delay?: number;
}

// Called by sibling rows on pointerenter.
//   - If no safe zone is active OR the cursor is already outside it,
//     `action` runs immediately.
//   - Otherwise `action` is deferred by `delay` ms. Call cancelPending() on
//     pointerleave to abort the deferred run.
export function safeOpen(cursorX: number, cursorY: number, action: () => void, opts: SafeOpenOpts = {}): void {
  if (pendingTimer !== null) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  const delay = opts.delay ?? 300;
  const inside =
    active !== null &&
    pointInTriangle({ x: cursorX, y: cursorY }, active.origin, active.a, active.b);
  if (!inside) {
    action();
    return;
  }
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    action();
  }, delay);
}

// Cancel a pending deferred action (call from pointerleave on the sibling row).
export function cancelPending(): void {
  if (pendingTimer !== null) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
}
