import type { Rect } from "../../sdk/platform/renderer/types.ts";

const box = (left: number, top: number, right: number, bottom: number): Rect => ({
  left,
  top,
  right,
  bottom,
  width: right - left,
  height: bottom - top,
});
const intersect = (a: Rect, b: Rect): Rect | null => {
  const r = box(
    Math.max(a.left, b.left),
    Math.max(a.top, b.top),
    Math.min(a.right, b.right),
    Math.min(a.bottom, b.bottom),
  );
  return r.width > 0 && r.height > 0 ? r : null;
};

/** Exposed strip plus stationary intersections and their displaced pixels.
 * All coordinates are window-local; delta is the content's scroll change.
 * The caller guarantees an integer-device-pixel client and displacement.
 * Snap outwards before clipping so fractional paint extents cannot leave a
 * one-pixel seam. Large or fragmented repairs prefer the full control path. */
export function scrollRasterRepairs(
  client: Rect,
  stationary: readonly Rect[],
  delta: number,
  scale: number,
  origin: { left: number; top: number },
): Rect[] | null {
  if (!delta) return [];
  if (
    !(scale > 0) ||
    !Number.isFinite(scale) ||
    !Number.isFinite(delta) ||
    Math.abs(delta) >= client.height
  )
    return null;
  const regions: Rect[] = [];
  const add = (input: Rect) => {
    let r = intersect(
      box(
        Math.floor((input.left - origin.left) * scale) / scale + origin.left,
        Math.floor((input.top - origin.top) * scale) / scale + origin.top,
        Math.ceil((input.right - origin.left) * scale) / scale + origin.left,
        Math.ceil((input.bottom - origin.top) * scale) / scale + origin.top,
      ),
      client,
    );
    if (!r) return;
    // Merge without increasing painted area. In particular, do not turn a
    // thin top/left pair into a bounding box covering the entire viewport.
    for (let i = 0; i < regions.length; i++) {
      const other = regions[i];
      const union = box(
        Math.min(r.left, other.left),
        Math.min(r.top, other.top),
        Math.max(r.right, other.right),
        Math.max(r.bottom, other.bottom),
      );
      const overlap = intersect(r, other);
      if (
        union.width * union.height <=
        r.width * r.height +
          other.width * other.height -
          (overlap ? overlap.width * overlap.height : 0)
      ) {
        r = union;
        regions.splice(i, 1);
        i = -1;
      }
    }
    regions.push(r);
  };
  add(
    delta > 0
      ? box(client.left, client.bottom - delta, client.right, client.bottom)
      : box(client.left, client.top, client.right, client.top - delta),
  );
  for (const extent of stationary) {
    // Only pixels inside the source viewport were moved. An extent just
    // outside it must not manufacture a displaced repair inside the target.
    const source = intersect(extent, client);
    if (!source) continue;
    add(source);
    add({ ...source, top: source.top - delta, bottom: source.bottom - delta });
  }
  const area = regions.reduce((sum, r) => sum + r.width * r.height, 0);
  // A cost ceiling, not a correctness tolerance. Includes the exposed strip;
  // overlapping regions count twice, making this conservative.
  return regions.length <= 8 && area <= (client.width * client.height) / 2 ? regions : null;
}
