import { HARD_STOP_BIAS } from "./linear-gradient.ts";
import type { GradientStop, RadialGradientState, Rect, RgbColor, ThemeColor } from "./types.ts";

/** CSS radial gradients default to farthest-corner sizing. */
export function radialGeometry(value: RadialGradientState, rect: Rect) {
  const x = rect.left + (rect.width * value.center[0]) / 100;
  const y = rect.top + (rect.height * value.center[1]) / 100;
  const dx = Math.max(Math.abs(x - rect.left), Math.abs(rect.right - x));
  const dy = Math.max(Math.abs(y - rect.top), Math.abs(rect.bottom - y));
  const radius = Math.hypot(dx, dy);
  const rx = value.shape === "circle" ? radius : dx * Math.SQRT2;
  const ry = value.shape === "circle" ? radius : dy * Math.SQRT2;
  if (![x, y, rx, ry].every(Number.isFinite)) throw new Error("Invalid radial gradient geometry");
  return { x, y, rx, ry };
}

/** Resolve omitted/decreasing stops, then crop the inaccessible negative radius. */
export function radialRamp(stops: readonly GradientStop[], color: (value: ThemeColor) => RgbColor) {
  if (stops.length < 2) throw new Error("Radial gradient requires at least two stops");
  const positions = stops.map((stop) => stop.position);
  positions[0] ??= 0;
  positions[positions.length - 1] ??= 100;
  let previous = -Infinity;
  for (let i = 0; i < positions.length; i++) {
    const position = positions[i];
    if (position === undefined) continue;
    if (!Number.isFinite(position)) throw new Error("Invalid radial gradient stop");
    previous = Math.max(previous, position);
    positions[i] = previous;
  }
  const placed = (index: number): number => {
    const position = positions[index];
    if (position === undefined) throw new Error("Radial gradient stop has not been placed");
    return position;
  };
  for (let left = 0; left < positions.length - 1; ) {
    let right = left + 1;
    while (positions[right] === undefined) right++;
    for (let i = left + 1; i < right; i++)
      positions[i] = placed(left) + ((placed(right) - placed(left)) * (i - left)) / (right - left);
    left = right;
  }
  let resolved = stops.map((stop, index) => ({
    position: placed(index),
    color: color(stop.color),
  }));
  const requiredAt = <T>(values: readonly T[], index: number, label: string): T => {
    const value = values[index];
    if (value === undefined)
      throw new RangeError(`${label} index ${String(index)} is out of range`);
    return value;
  };
  const lastStop = requiredAt(resolved, resolved.length - 1, "Last radial stop");
  const first = resolved.findIndex((stop) => stop.position >= 0);
  if (first < 0 || lastStop.position === 0) {
    const last = lastStop.color;
    return {
      extent: 1,
      stops: [
        { position: 0, color: last },
        { position: 1, color: last },
      ],
    };
  }
  if (first > 0) {
    const a = requiredAt(resolved, first - 1, "Radial stop before zero"),
      b = requiredAt(resolved, first, "Radial stop at zero");
    const t = -a.position / (b.position - a.position);
    const opacity = a.color.opacity * (1 - t) + b.color.opacity * t;
    const channel = (index: 0 | 1 | 2) => {
      if (opacity === 0) return 0;
      const aChannel = a.color.rgb[index];
      const bChannel = b.color.rgb[index];
      return (aChannel * a.color.opacity * (1 - t) + bChannel * b.color.opacity * t) / opacity;
    };
    const edge: RgbColor = { rgb: [channel(0), channel(1), channel(2)], opacity };
    resolved = [{ position: 0, color: edge }, ...resolved.slice(first)];
  }
  const extent = Math.max(100, lastStop.position);
  return {
    extent: extent / 100,
    stops: resolved.map((stop) => ({ ...stop, position: stop.position / extent })),
  };
}

type RadialRamp = ReturnType<typeof radialRamp>;

/** A ramp with a hard stop (two stops at one position), moved outward by
 *  `HARD_STOP_BIAS` CSS px along the ellipse's major axis; a soft ramp is
 *  returned as it is.
 *
 *  The radial twin of `linearGeometry`'s bias: a hard edge whose radius puts
 *  it exactly on a device pixel centre (a centre on a pixel centre at scale 1
 *  or 3, an integer radius) gives either colour there depending on float
 *  rounding the GPU does differently for a clipped draw, so a damage-clipped
 *  compose could draw that ring's pixels in the other colour (Task 8). Every
 *  stop moves by the same shift in unit-ellipse terms, so the gradient keeps
 *  its shape and the centre keeps the first stop's colour; in CSS px the
 *  move differs per axis (the bias along the major axis, `bias × minor /
 *  major` along the minor), so the minor axis's margin from the tie falls as
 *  1 / aspect and a very flat ellipse may move it less than the GPU resolves. */
export function withHardStopBias(
  ramp: RadialRamp,
  geometry: { readonly rx: number; readonly ry: number },
): RadialRamp {
  const hard = ramp.stops.some((stop, i) => i > 0 && stop.position === ramp.stops[i - 1]?.position);
  const minor = Math.min(geometry.rx, geometry.ry);
  const major = Math.max(geometry.rx, geometry.ry);
  if (!hard || !(minor > 0)) return ramp;
  // In unit-ellipse terms, where `extent` is the last stop's radius. One
  // shift moves each axis in proportion to its radius: measured on the
  // major axis, no edge moves more than the bias (an rx 400, ry 4 ellipse
  // measured on its minor axis moved 1.6 CSS px), and the minor axis still
  // moves a positive sliver (`bias * minor / major`), which breaks its tie.
  const shift = HARD_STOP_BIAS / major;
  const extent = ramp.extent + shift;
  return {
    extent,
    stops: ramp.stops.map((stop) => ({
      ...stop,
      position: (stop.position * ramp.extent + shift) / extent,
    })),
  };
}
