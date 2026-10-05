/** Recover layout coordinates from four projected points on an element's plane.
 * Unlike bounding-box scale ratios, this also handles CSS perspective. */
export interface PlanePoint {
  x: number;
  y: number;
}

export function projectiveCoordinates(
  screen: readonly PlanePoint[],
  layout: readonly PlanePoint[],
): (point: PlanePoint) => PlanePoint {
  if (screen.length !== 4 || layout.length !== 4)
    throw new Error("A projective plane needs four point pairs");
  const rows = screen.flatMap(({ x, y }, i) => {
    const target = layout[i];
    return [
      [x, y, 1, 0, 0, 0, -target.x * x, -target.x * y, target.x],
      [0, 0, 0, x, y, 1, -target.y * x, -target.y * y, target.y],
    ];
  });
  for (let column = 0; column < 8; column++) {
    let pivot = column;
    for (let row = column + 1; row < 8; row++)
      if (Math.abs(rows[row][column]) > Math.abs(rows[pivot][column])) pivot = row;
    [rows[column], rows[pivot]] = [rows[pivot], rows[column]];
    const divisor = rows[column][column];
    if (Math.abs(divisor) < 1e-10) throw new Error("Editor presentation plane is singular");
    for (let i = column; i <= 8; i++) rows[column][i] /= divisor;
    for (let row = 0; row < 8; row++) {
      if (row === column) continue;
      const factor = rows[row][column];
      for (let i = column; i <= 8; i++) rows[row][i] -= factor * rows[column][i];
    }
  }
  const h = rows.map((row) => row[8]);
  return ({ x, y }) => {
    const w = h[6] * x + h[7] * y + 1;
    return { x: (h[0] * x + h[1] * y + h[2]) / w, y: (h[3] * x + h[4] * y + h[5]) / w };
  };
}
