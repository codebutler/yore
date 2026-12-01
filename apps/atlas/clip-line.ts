// Cuts a polyline to a box. Atlas's map worker strokes a frame's lines in
// frame pixels; a long straight piece (a highway across a state at zoom 12)
// can reach tens of thousands of pixels past the screen, and the GPU
// computes a stroke's outline in 32-bit floats in device pixels, so a stroke
// that long comes out a fraction of a pixel off, and differently in two
// layers at different places (map-worker.ts: a highway hops when a layer is
// swapped in). Cut to the frame's extent, every stroke stays within a few
// screens of its layer. Pure.

/** Points a..b−1 of the flat x, y list `xy`, cut to `box` (x0, y0, x1,
 *  y1): each stretch inside is handed to `emit` as a flat list, in order.
 *  A polyline wholly inside is handed over unchanged. */
export function clipPolyline(
  xy: ArrayLike<number>,
  a: number,
  b: number,
  box: readonly [number, number, number, number],
  emit: (piece: number[]) => void,
): void {
  const [x0, y0, x1, y1] = box;
  let inside = true;
  for (let i = a; i < b && inside; i++) {
    const x = xy[2 * i] ?? 0;
    const y = xy[2 * i + 1] ?? 0;
    inside = x >= x0 && x <= x1 && y >= y0 && y <= y1;
  }
  if (inside) {
    const piece: number[] = [];
    for (let i = a; i < b; i++) piece.push(xy[2 * i] ?? 0, xy[2 * i + 1] ?? 0);
    emit(piece);
    return;
  }
  let piece: number[] = [];
  const flush = () => {
    if (piece.length >= 4) emit(piece);
    piece = [];
  };
  for (let i = a; i + 1 < b; i++) {
    const px = xy[2 * i] ?? 0;
    const py = xy[2 * i + 1] ?? 0;
    const dx = (xy[2 * i + 2] ?? 0) - px;
    const dy = (xy[2 * i + 3] ?? 0) - py;
    // Liang–Barsky: the part of the segment, t0..t1, inside the box.
    let t0 = 0;
    let t1 = 1;
    let visible = true;
    for (const [p, q] of [
      [-dx, px - x0],
      [dx, x1 - px],
      [-dy, py - y0],
      [dy, y1 - py],
    ] as const) {
      if (p === 0) {
        if (q < 0) visible = false;
      } else {
        const r = q / p;
        if (p < 0) t0 = Math.max(t0, r);
        else t1 = Math.min(t1, r);
      }
    }
    if (!visible || t0 > t1) {
      flush();
      continue;
    }
    if (t0 > 0) flush();
    // Clamped: t·d can land a rounding error outside the box.
    const cx = (x: number) => Math.min(x1, Math.max(x0, x));
    const cy = (y: number) => Math.min(y1, Math.max(y0, y));
    if (!piece.length) piece.push(cx(px + t0 * dx), cy(py + t0 * dy));
    piece.push(cx(px + t1 * dx), cy(py + t1 * dy));
    if (t1 < 1) flush();
  }
  flush();
}
