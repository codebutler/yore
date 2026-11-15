/** Recover layout coordinates from four projected points on an element's plane.
 * Unlike bounding-box scale ratios, this also handles CSS perspective. */
export interface PlanePoint {
  x: number;
  y: number;
}

type EquationRow = [number, number, number, number, number, number, number, number, number];
function equationAt(rows: readonly EquationRow[], index: number): EquationRow {
  const row = rows[index];
  if (!row) throw new RangeError(`Projective equation ${String(index)} is missing`);
  return row;
}
function equationValue(row: EquationRow, index: number): number {
  const value = row[index];
  if (value === undefined)
    throw new RangeError(`Projective equation column ${String(index)} is missing`);
  return value;
}
function setEquationValue(row: EquationRow, index: number, value: number): void {
  if (index < 0 || index >= row.length)
    throw new RangeError(`Projective equation column ${String(index)} is out of bounds`);
  row[index] = value;
}
function pointAt(points: readonly PlanePoint[], index: number): PlanePoint {
  const point = points[index];
  if (!point) throw new RangeError(`Projective point ${String(index)} is missing`);
  return point;
}

export function projectiveCoordinates(
  screen: readonly PlanePoint[],
  layout: readonly PlanePoint[],
): (point: PlanePoint) => PlanePoint {
  if (screen.length !== 4 || layout.length !== 4)
    throw new Error("A projective plane needs four point pairs");
  const rows: EquationRow[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = pointAt(screen, i);
    const target = pointAt(layout, i);
    rows.push(
      [x, y, 1, 0, 0, 0, -target.x * x, -target.x * y, target.x],
      [0, 0, 0, x, y, 1, -target.y * x, -target.y * y, target.y],
    );
  }
  for (let column = 0; column < 8; column++) {
    let pivot = column;
    for (let row = column + 1; row < 8; row++)
      if (
        Math.abs(equationValue(equationAt(rows, row), column)) >
        Math.abs(equationValue(equationAt(rows, pivot), column))
      )
        pivot = row;
    const pivotRow = equationAt(rows, pivot);
    const columnRow = equationAt(rows, column);
    rows[column] = pivotRow;
    rows[pivot] = columnRow;
    const activeRow = equationAt(rows, column);
    const divisor = equationValue(activeRow, column);
    if (Math.abs(divisor) < 1e-10) throw new Error("Editor presentation plane is singular");
    for (let i = column; i <= 8; i++)
      setEquationValue(activeRow, i, equationValue(activeRow, i) / divisor);
    for (let row = 0; row < 8; row++) {
      if (row === column) continue;
      const currentRow = equationAt(rows, row);
      const factor = equationValue(currentRow, column);
      const normalizedPivot = equationAt(rows, column);
      for (let i = column; i <= 8; i++)
        setEquationValue(
          currentRow,
          i,
          equationValue(currentRow, i) - factor * equationValue(normalizedPivot, i),
        );
    }
  }
  const h: [number, number, number, number, number, number, number, number] = [
    equationAt(rows, 0)[8],
    equationAt(rows, 1)[8],
    equationAt(rows, 2)[8],
    equationAt(rows, 3)[8],
    equationAt(rows, 4)[8],
    equationAt(rows, 5)[8],
    equationAt(rows, 6)[8],
    equationAt(rows, 7)[8],
  ];
  return ({ x, y }) => {
    const w = h[6] * x + h[7] * y + 1;
    return { x: (h[0] * x + h[1] * y + h[2]) / w, y: (h[3] * x + h[4] * y + h[5]) / w };
  };
}
