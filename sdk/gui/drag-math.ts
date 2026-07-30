// The grid-snap + quadratic sub-cell "elastic" math that both of pc's
// hand-rolled pointer-drag loops (SplitView's divider in toolkit.ts, and
// yore-window.js's titlebar/resize drag) independently reimplement. Lifted out
// here as a PURE, bun-tested module so `Widget.draggable`'s `snap` option and
// any future window-drag port (yore-window.js is NOT touched by this change —
// it keeps its own copy for now, see PR 1.1) share one formula instead of
// three copies drifting apart.
//
// The idea: a dragged value snaps to the nearest multiple of `cell`, but
// instead of jumping discretely between cells, the last half-cell of travel
// "gives" continuously (a quadratic ease) so the motion still feels analog
// right up to (and just past) each snap point. yore-window.js's drag loop
// applies this to window position (`left`/`top`), its resize loop applies it
// to width/height — same shape, same formula, different axes.

/** Round `value` to the nearest multiple of `cell`. */
export function snapToCell(value: number, cell: number): number {
  return Math.round(value / cell) * cell;
}

/** The quadratic sub-cell "elastic" offset: given the raw distance between an
 *  unsnapped value and its snapped neighbor (`rawMinusSnapped`), returns a
 *  continuous offset bounded to `±cell/2` that eases toward the raw position
 *  instead of jumping. `offset(d) = clamp(d, -half, half)`, then
 *  `d * |d| / half` — quadratic (so small offsets are subtle and the offset
 *  accelerates toward the ±half bound), continuous at both the origin
 *  (`d=0` → `0`) and the clamp boundary (`d=half` → `half`), and odd-symmetric
 *  (`offset(-d) === -offset(d)`). Same formula as yore-window.js's
 *  `onMove` (drag: `dL`/`dT` → `offX`/`offY`) and `_wireResize` (`dW`/`dH` →
 *  `easedW`/`easedH`). */
export function elasticOffset(rawMinusSnapped: number, cell: number): number {
  const half = cell / 2;
  const d = Math.max(-half, Math.min(half, rawMinusSnapped));
  return (d * Math.abs(d)) / half;
}

export interface SnapResult {
  /** `raw` rounded to the nearest multiple of `cell`. */
  readonly snapped: number;
  /** The continuous elastic offset from `snapped` toward `raw` (bounded to
   *  `±cell/2`). Zero exactly at a snap point. */
  readonly offset: number;
  /** `snapped + offset` — the value to actually paint (position or size)
   *  while a drag is in flight. */
  readonly eased: number;
}

/** Snap `raw` to `cell` and compute the sub-cell elastic offset in one call —
 *  the exact `{ snapped, offset, eased }` triple yore-window.js's drag/resize
 *  loops derive by hand at each pointermove. */
export function snapWithElastic(raw: number, cell: number): SnapResult {
  const snapped = snapToCell(raw, cell);
  const offset = elasticOffset(raw - snapped, cell);
  return { snapped, offset, eased: snapped + offset };
}
