import type { LinearGradientState, Rect, RepeatingLinearGradientState } from "./types.ts";

/** CSS px a gradient with a hard stop is moved along its line, so the edge
 *  never ties with a pixel centre (see `linearGeometry`). */
export const HARD_STOP_BIAS = 1 / 64;

/** Where a (repeating) linear gradient's line runs, as CSS draws it.
 *
 * `rect` is the gradient's positioning area: the box's PADDING box
 * (`background-origin: padding-box`), even though the fill covers the border
 * box beneath the borders. The line passes through the area's centre at
 * `angleDegrees` (0 = towards the top) and is as long as the area projected
 * onto it, so stop `0` sits on the area's starting edge. A repeating gradient
 * tiles from there, so its phase is fixed by that edge: anchoring it to the
 * border box instead shifts every stripe by the border's width (the striped
 * titlebar's 1px bottom rule inverted its pin-stripes under Skia).
 *
 * Returns the line's start and end (the first and last stop) and each stop's
 * offset along it in 0..1, ready for a shader. */
export function linearGeometry(
  gradient: LinearGradientState | RepeatingLinearGradientState,
  rect: Rect,
) {
  const radians = (gradient.angleDegrees * Math.PI) / 180;
  const dx = Math.sin(radians),
    dy = -Math.cos(radians);
  const extent = Math.abs(rect.width * dx) + Math.abs(rect.height * dy);
  const positions = gradient.stops.map((stop, i) => {
    if (stop.position === undefined) return (i * extent) / (gradient.stops.length - 1);
    if (typeof stop.position === "number") return (stop.position * extent) / 100;
    if (stop.position.unit === "px") return stop.position.value;
    if (stop.position.unit === "percent") return (stop.position.value * extent) / 100;
    throw new Error("Gradient stop requires a pixel or percentage position");
  });
  const first = positions[0];
  const last = positions[positions.length - 1];
  if (first === undefined || last === undefined)
    throw new Error("Gradient requires at least one stop position");
  if (last <= first) throw new Error("Gradient must have a positive span");
  // A hard stop (two stops at one position) is an edge the shader samples
  // at pixel centres. At a fractional scale such an edge can land exactly on
  // a centre (1 CSS px at scale 1.5 is device 1.5), and which colour that
  // tie gives depends on float rounding the GPU does differently for a
  // clipped draw: a damage-clipped compose then drew whole rows of a 2 px
  // scanline pattern in the other colour (Task 8, delta 8-14). Moving the
  // line a sliver along itself keeps every hard edge off the centres at
  // common scales without a visible shift. Soft gradients are untouched.
  const hard = positions.some((position, i) => i > 0 && position === positions[i - 1]);
  const bias = hard ? HARD_STOP_BIAS : 0;
  const startX = (rect.left + rect.right) / 2 - (dx * extent) / 2 + dx * bias;
  const startY = (rect.top + rect.bottom) / 2 - (dy * extent) / 2 + dy * bias;
  return {
    start: [startX + dx * first, startY + dy * first] as [number, number],
    end: [startX + dx * last, startY + dy * last] as [number, number],
    offsets: positions.map((position) => (position - first) / (last - first)),
  };
}

/** The tiles a background image covers, as CSS lays them out with
 * `background-repeat: repeat`: one image the size of the positioning area,
 * repeated from it across the painting area. A box's border is painted from
 * the NEIGHBOURING tile, so what shows under a translucent border is the far
 * edge of the gradient, not the gradient continued. Each tile carries its
 * offset from the positioning area and the part of the painting area it
 * covers. An empty positioning area paints nothing. */
export function backgroundTiles(positioning: Rect, painting: Rect) {
  const tiles: { dx: number; dy: number; clip: Rect }[] = [];
  const width = positioning.width,
    height = positioning.height;
  if (!(width > 0 && height > 0) || !(painting.width > 0 && painting.height > 0)) return tiles;
  const firstX = Math.floor((painting.left - positioning.left) / width);
  const lastX = Math.ceil((painting.right - positioning.left) / width) - 1;
  const firstY = Math.floor((painting.top - positioning.top) / height);
  const lastY = Math.ceil((painting.bottom - positioning.top) / height) - 1;
  for (let iy = firstY; iy <= lastY; iy++)
    for (let ix = firstX; ix <= lastX; ix++) {
      const dx = ix * width,
        dy = iy * height;
      const left = Math.max(painting.left, positioning.left + dx);
      const top = Math.max(painting.top, positioning.top + dy);
      const right = Math.min(painting.right, positioning.right + dx);
      const bottom = Math.min(painting.bottom, positioning.bottom + dy);
      if (right > left && bottom > top)
        tiles.push({
          dx,
          dy,
          clip: { left, top, right, bottom, width: right - left, height: bottom - top },
        });
    }
  return tiles;
}
