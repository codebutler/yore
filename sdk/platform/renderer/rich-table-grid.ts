// A table's cell grid by HTML's table model: each cell, in document order,
// takes the first column its row has free (a cell from a row above may hold
// one with its rowspan) and the columns and rows it spans. Pure.

/** One row's cells, each by its `colspan` and `rowspan` attributes. */
export type RichTableRows = readonly (readonly {
  readonly colspan?: string;
  readonly rowspan?: string;
}[])[];

export interface RichTableGrid {
  /** Every cell in document order: its first column and its spans. */
  readonly cells: readonly {
    readonly column: number;
    readonly colSpan: number;
    readonly rowSpan: number;
  }[];
  /** How many columns the table has. */
  readonly columns: number;
}

/** The grid. HTML's limits hold — 1000 columns a cell, 65534 rows, never
 *  past the last row, and `rowspan="0"` reaches the last one — and placing a
 *  cell costs its column span, however many rows it spans: a pasted table's
 *  spans are not trusted to be small. */
export function richTableGrid(rows: RichTableRows): RichTableGrid {
  // Each column's first row not yet held by a cell from above.
  const freeFrom: number[] = [];
  const cells: { column: number; colSpan: number; rowSpan: number }[] = [];
  let columns = 0;
  const span = (value: string | undefined, most: number) => {
    const count = value === undefined ? 1 : Number.parseInt(value, 10);
    return Number.isFinite(count) ? Math.min(most, Math.max(1, count)) : 1;
  };
  rows.forEach((row, rowIndex) => {
    let column = 0;
    for (const cell of row) {
      while ((freeFrom[column] ?? 0) > rowIndex) column++;
      const colSpan = span(cell.colspan, 1000);
      const rest = rows.length - rowIndex;
      const rowSpan = cell.rowspan === "0" ? rest : span(cell.rowspan, Math.min(rest, 65534));
      for (let c = column; c < column + colSpan; c++) freeFrom[c] = rowIndex + rowSpan;
      cells.push({ column, colSpan, rowSpan });
      column += colSpan;
      columns = Math.max(columns, column);
    }
  });
  return { cells, columns };
}
