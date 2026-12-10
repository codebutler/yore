// Scrolling a window's cached raster by moving its pixels. When the only
// thing that changed since the raster was drawn is a scroll offset, what the
// scroller showed is still right, only displaced: the part that stays in view
// is copied by the scroll distance, and only what scrolled in (with whatever
// else changed) is repainted. The renderer decides when a scroller qualifies
// (`SkiaTree`'s `#scrollShiftPlan`); this is the geometry, in whole backing
// pixels, since a copy cannot resample.
import type { Rect } from "./types.ts";

/** A copy within one raster: the backing-pixel rect `from` moved by
 *  (`dx`, `dy`) backing pixels. All whole numbers. */
export interface ScrollCopy {
  readonly from: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  };
  readonly dx: number;
  readonly dy: number;
}

/** How far apart a scaled distance may be from a whole pixel and still copy. */
const WHOLE = 1e-3;

function rect(left: number, top: number, right: number, bottom: number): Rect {
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

/**
 * Where a scroll that moved a viewport's content by `move` (window units:
 * the content's new position less its old one) copies the raster, and what
 * it leaves to repaint (`exposed`, window units: the viewport less where the
 * copy landed). `null` when the move is not a whole number of backing pixels
 * at `scale`: copied pixels would land between pixels. `copy` is null when
 * nothing stays in view.
 *
 * The raster's pixel (x, y) shows window point origin + (x, y) / scale. A
 * viewport edge between pixels is left to the repaint: the copy takes only
 * whole pixels inside the viewport, at both ends.
 */
export function planScrollCopy(
  viewport: Rect,
  move: { readonly dx: number; readonly dy: number },
  origin: { readonly left: number; readonly top: number },
  scale: number,
): { readonly copy: ScrollCopy | null; readonly exposed: readonly Rect[] } | null {
  const mx = move.dx * scale,
    my = move.dy * scale;
  const dx = Math.round(mx),
    dy = Math.round(my);
  if (Math.abs(mx - dx) > WHOLE || Math.abs(my - dy) > WHOLE) return null;
  if (viewport.width <= 0 || viewport.height <= 0) return { copy: null, exposed: [] };
  const inward = (value: number, up: boolean) => {
    const nearest = Math.round(value);
    if (Math.abs(value - nearest) <= WHOLE) return nearest;
    return up ? Math.ceil(value) : Math.floor(value);
  };
  const left = inward((viewport.left - origin.left) * scale, true),
    top = inward((viewport.top - origin.top) * scale, true),
    right = inward((viewport.right - origin.left) * scale, false),
    bottom = inward((viewport.bottom - origin.top) * scale, false);
  // Where the copy lands: the whole pixels in view both before and after.
  const toLeft = Math.max(left, left + dx),
    toTop = Math.max(top, top + dy),
    toRight = Math.min(right, right + dx),
    toBottom = Math.min(bottom, bottom + dy);
  if (toRight <= toLeft || toBottom <= toTop) return { copy: null, exposed: [viewport] };
  const window = (x: number, y: number) => ({
    x: x / scale + origin.left,
    y: y / scale + origin.top,
  });
  const a = window(toLeft, toTop),
    b = window(toRight, toBottom);
  const exposed: Rect[] = [];
  const add = (l: number, t: number, r: number, b2: number) => {
    if (r > l && b2 > t) exposed.push(rect(l, t, r, b2));
  };
  add(viewport.left, viewport.top, viewport.right, a.y);
  add(viewport.left, b.y, viewport.right, viewport.bottom);
  add(viewport.left, a.y, a.x, b.y);
  add(b.x, a.y, viewport.right, b.y);
  return {
    copy: {
      from: { left: toLeft - dx, top: toTop - dy, right: toRight - dx, bottom: toBottom - dy },
      dx,
      dy,
    },
    exposed,
  };
}

/** How far a scroll moved a viewport's content (window units: its new
 *  position less its old one). */
export interface ScrollMove {
  readonly dx: number;
  readonly dy: number;
}

/** Where a copy of `view` moved by `move` lands the old frame's pixels in
 *  `changed` (window units, as the old frame placed them): each part inside
 *  the view, moved, within the view again. A node outside the scroller that
 *  painted there and has since changed (hidden, moved, removed) is damaged
 *  where it was, but the copy carries its old pixels along with the content,
 *  so where they land is repainted too. */
export function carriedDamage(changed: readonly Rect[], view: Rect, move: ScrollMove): Rect[] {
  const result: Rect[] = [];
  for (const old of changed) {
    const l = Math.max(old.left, view.left) + move.dx,
      t = Math.max(old.top, view.top) + move.dy,
      r = Math.min(old.right, view.right) + move.dx,
      b = Math.min(old.bottom, view.bottom) + move.dy;
    const left = Math.max(l, view.left),
      top = Math.max(t, view.top),
      right = Math.min(r, view.right),
      bottom = Math.min(b, view.bottom);
    if (right > left && bottom > top) result.push(rect(left, top, right, bottom));
  }
  return result;
}

/** The band `width` deep inside `box`'s edges, within `within`: where a
 *  node's paint over its content (an inset outline, edge strokes) can fall
 *  in a viewport it does not move with. */
export function edgeBand(box: Rect, width: number, within: Rect): Rect[] {
  if (width <= 0) return [];
  const bands = [
    rect(box.left, box.top, box.right, Math.min(box.bottom, box.top + width)),
    rect(box.left, Math.max(box.top, box.bottom - width), box.right, box.bottom),
    rect(box.left, box.top, Math.min(box.right, box.left + width), box.bottom),
    rect(Math.max(box.left, box.right - width), box.top, box.right, box.bottom),
  ];
  const result: Rect[] = [];
  for (const band of bands) {
    const l = Math.max(band.left, within.left),
      t = Math.max(band.top, within.top),
      r = Math.min(band.right, within.right),
      b = Math.min(band.bottom, within.bottom);
    if (r > l && b > t) result.push(rect(l, t, r, b));
  }
  return result;
}

/** Where `extent` (a neighbour's paint) reaches into `view` across one whole
 *  edge, as a band (`overlap`) and the view left once it is taken out
 *  (`rest`). `null` when the overlap is not such a band, or leaves nothing:
 *  then the neighbour cannot be kept out of a copy of the view. */
export function edgeOverlap(
  view: Rect,
  extent: Rect,
): { readonly overlap: Rect; readonly rest: Rect } | null {
  const l = Math.max(view.left, extent.left),
    t = Math.max(view.top, extent.top),
    r = Math.min(view.right, extent.right),
    b = Math.min(view.bottom, extent.bottom);
  if (r <= l || b <= t) return null;
  const overlap = rect(l, t, r, b);
  let rest: Rect | null = null;
  if (t <= view.top && b >= view.bottom) {
    if (l <= view.left) rest = rect(r, view.top, view.right, view.bottom);
    else if (r >= view.right) rest = rect(view.left, view.top, l, view.bottom);
  } else if (l <= view.left && r >= view.right) {
    if (t <= view.top) rest = rect(view.left, b, view.right, view.bottom);
    else if (b >= view.bottom) rest = rect(view.left, view.top, view.right, t);
  }
  return rest && rest.width > 0 && rest.height > 0 ? { overlap, rest } : null;
}
