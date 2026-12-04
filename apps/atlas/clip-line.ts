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

/** Cuts a polyline where it crosses a grid of `cell`-pixel squares whose
 *  lines fall at multiples of `cell` after adding `ox`, `oy` (the world's
 *  grid, for a frame at that offset), handing each run inside one square to
 *  `emit` with the square's column and row. A long stroke becomes strokes
 *  no longer than a square or two, cut at the same world points in every
 *  frame. Pure. */
export function splitOnGrid(
  piece: readonly number[],
  cell: number,
  ox: number,
  oy: number,
  emit: (run: number[], col: number, row: number) => void,
): void {
  if (piece.length < 4) return;
  const sq = (x: number, y: number): [number, number] => [
    Math.floor((x + ox) / cell),
    Math.floor((y + oy) / cell),
  ];
  let run: number[] = [piece[0] ?? 0, piece[1] ?? 0];
  let [col, row] = sq(run[0] ?? 0, run[1] ?? 0);
  for (let i = 2; i + 1 < piece.length; i += 2) {
    const ax = piece[i - 2] ?? 0;
    const ay = piece[i - 1] ?? 0;
    const bx = piece[i] ?? 0;
    const by = piece[i + 1] ?? 0;
    // Where the segment crosses grid lines, in order along it.
    const ts: number[] = [];
    const cross = (a: number, b: number, o: number) => {
      if (a === b) return;
      const lo = Math.min(a, b) + o;
      const hi = Math.max(a, b) + o;
      for (let g = Math.floor(lo / cell) + 1; g * cell < hi; g++)
        ts.push((g * cell - o - a) / (b - a));
    };
    cross(ax, bx, ox);
    cross(ay, by, oy);
    ts.sort((p, q) => p - q);
    for (const t of ts) {
      const x = ax + t * (bx - ax);
      const y = ay + t * (by - ay);
      run.push(x, y);
      emit(run, col, row);
      run = [x, y];
      // The square past the crossing: a little further along the segment.
      [col, row] = sq(ax + (t + 1e-9) * (bx - ax), ay + (t + 1e-9) * (by - ay));
    }
    run.push(bx, by);
  }
  if (run.length >= 4) emit(run, col, row);
}
