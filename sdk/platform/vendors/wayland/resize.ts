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

/**
 * Compute the new window rect for an in-progress edge/corner resize.
 *
 * Right/bottom edges grow the size with the pointer. Left/top edges grow the size in
 * the opposite direction AND move the window origin so the FAR edge (the one not being
 * dragged) stays anchored in place. The origin is recomputed from the CLAMPED size so a
 * min-size clamp can't let the anchored edge drift.
 *
 * @param {{ left: number, top: number, w: number, h: number }} start  rect at grab start
 * @param {number} edges  xdg resize-edge bitmask
 * @param {number} dx     pointer delta x since grab start (px)
 * @param {number} dy     pointer delta y since grab start (px)
 * @param {number} [min]  minimum width/height (px)
 * @returns {{ left: number, top: number, w: number, h: number }}
 */
export function computeResizeGeometry(
  start: { left: number; top: number; w: number; h: number },
  edges: number,
  dx: number,
  dy: number,
  min: number = 60,
): { left: number; top: number; w: number; h: number } {
  let left = start.left;
  let top = start.top;
  let w = start.w;
  let h = start.h;

  if (edges & RESIZE_RIGHT) w = start.w + dx;
  if (edges & RESIZE_LEFT) w = start.w - dx;
  if (edges & RESIZE_BOTTOM) h = start.h + dy;
  if (edges & RESIZE_TOP) h = start.h - dy;

  w = Math.max(min, Math.round(w));
  h = Math.max(min, Math.round(h));

  // Anchor the far edge: shift the origin by exactly the (clamped) size change.
  if (edges & RESIZE_LEFT) left = start.left + (start.w - w);
  if (edges & RESIZE_TOP) top = start.top + (start.h - h);

  return { left: Math.round(left), top: Math.round(top), w, h };
}
