// sdk/platform/vendors/wayland/resize.ts — pure geometry for a guest-initiated (CSD) interactive resize.
//
// A CSD Wayland app draws its OWN edge/corner resize handles; grabbing one sends
// xdg_toplevel.resize(edges), which Greenfield forwards to the DOM-windows shell as
// surfaceResizeRequested(cs, edges) (greenfield#8). The shell then follows the pointer
// and resizes the yore-window. This module is the pointer-delta → new-rect math, kept as
// a browser-free leaf so it can be unit-tested headless (bun test) without importing the
// compositor / greenfield bundle.

// xdg resize-edge bitmask (matches WlShellSurfaceResize: top=1, bottom=2, left=4, right=8;
// corners are the OR of two — e.g. bottom-right = 10, top-left = 5).
export const RESIZE_TOP = 1;
export const RESIZE_BOTTOM = 2;
export const RESIZE_LEFT = 4;
export const RESIZE_RIGHT = 8;

export type ResizeLimit = { w?: number; h?: number };

/**
 * Compute the new window rect for an in-progress edge/corner resize.
 *
 * Right/bottom edges grow the size with the pointer. Left/top edges grow the size in
 * the opposite direction AND move the window origin so the FAR edge (the one not being
 * dragged) stays anchored in place. The origin is recomputed from the CLAMPED size so a
 * min-size clamp can't let the anchored edge drift.
 *
 * `min` is one floor for both axes, or a per-axis floor (a guest's xdg min size).
 * `max` clamps each axis whose value is > 0 (a guest's xdg max size; 0 is unbounded).
 */
export function computeResizeGeometry(
  start: { left: number; top: number; w: number; h: number },
  edges: number,
  dx: number,
  dy: number,
  min: number | ResizeLimit = 60,
  max?: ResizeLimit,
): { left: number; top: number; w: number; h: number } {
  let left = start.left;
  let top = start.top;
  let w = start.w;
  let h = start.h;

  if (edges & RESIZE_RIGHT) w = start.w + dx;
  if (edges & RESIZE_LEFT) w = start.w - dx;
  if (edges & RESIZE_BOTTOM) h = start.h + dy;
  if (edges & RESIZE_TOP) h = start.h - dy;

  const floor = (axis: "w" | "h") => (typeof min === "number" ? min : (min[axis] ?? 0));
  const ceil = (axis: "w" | "h") => {
    const cap = max?.[axis] ?? 0;
    return cap > 0 ? cap : Number.POSITIVE_INFINITY;
  };
  w = Math.min(ceil("w"), Math.max(floor("w"), Math.round(w)));
  h = Math.min(ceil("h"), Math.max(floor("h"), Math.round(h)));

  // Anchor the far edge: shift the origin by exactly the (clamped) size change.
  if (edges & RESIZE_LEFT) left = start.left + (start.w - w);
  if (edges & RESIZE_TOP) top = start.top + (start.h - h);

  return { left: Math.round(left), top: Math.round(top), w, h };
}
