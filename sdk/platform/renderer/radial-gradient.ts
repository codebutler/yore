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
  // The input has at least two stops; mapping preserves its dense, nonempty shape.
  const lastStop = resolved[resolved.length - 1];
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
    const a = resolved[first - 1],
      b = resolved[first];
    const t = -a.position / (b.position - a.position);
    const opacity = a.color.opacity * (1 - t) + b.color.opacity * t;
    const channel = (index: number) =>
      opacity === 0
        ? 0
        : (a.color.rgb[index] * a.color.opacity * (1 - t) +
            b.color.rgb[index] * b.color.opacity * t) /
          opacity;
    const edge: RgbColor = { rgb: [channel(0), channel(1), channel(2)], opacity };
    resolved = [{ position: 0, color: edge }, ...resolved.slice(first)];
  }
  const extent = Math.max(100, lastStop.position);
  return {
    extent: extent / 100,
    stops: resolved.map((stop) => ({ ...stop, position: stop.position / extent })),
  };
}
