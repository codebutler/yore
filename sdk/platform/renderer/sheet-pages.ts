// A sheet drawn for paper: where its columns are and what each cell draws,
// as values. Drawing them is `native/pdf-export.ts`'s; measuring text is the
// caller's, so this needs no renderer.

import {
  printableCells,
  SHEET_PRINT,
  sheetCellAlign,
  sheetCellText,
  sheetColumnName,
  type PrintableSheet,
} from "../printable-sheet.ts";

export interface SheetTextStyle {
  readonly bold: boolean;
  readonly italic: boolean;
}

export interface SheetPageCell extends SheetTextStyle {
  readonly text: string;
  readonly align: "left" | "center" | "right";
  /** A column letter or a row number. */
  readonly header: boolean;
}

export interface SheetPages {
  /** Each column's left edge, and the last one's right, CSS px. */
  readonly columns: readonly number[];
  readonly rowHeight: number;
  /** Rows, the column letters' first. */
  readonly rows: number;
  readonly width: number;
  readonly height: number;
  /** The cell at `column`, `row` (0 is the letters' row, the numbers' column). */
  cell(column: number, row: number): SheetPageCell;
}

const HEADER = { align: "center", header: true, bold: true, italic: false } as const;

/** Lays `sheet` out at its natural size, each column as wide as its widest
 *  cell; null for a sheet with no cells. `measure` is a text's width;
 *  `pause` is awaited between columns' cells so a big sheet does not hold
 *  the caller's thread. */
export async function layoutSheet(
  sheet: PrintableSheet,
  measure: (text: string, style: SheetTextStyle) => number,
  lineHeight: number,
  pause: () => Promise<void> = () => Promise.resolve(),
): Promise<SheetPages | null> {
  const cells = printableCells(sheet);
  if (!cells.columns || !cells.rows) return null;
  const at = (column: number, row: number): SheetPageCell => {
    if (!row) return { ...HEADER, text: sheetColumnName(column) };
    if (!column) return { ...HEADER, text: String(row) };
    const cell = cells.cell(column, row);
    return {
      header: false,
      text: sheetCellText(cell),
      align: cell ? sheetCellAlign(cell) : "left",
      bold: cell?.bold ?? false,
      italic: cell?.italic ?? false,
    };
  };
  const frame = SHEET_PRINT.padX * 2 + 1;
  const columns = [0];
  let left = 0;
  for (let column = 0; column <= cells.columns; column++) {
    let widest = 0;
    // The digits of a face are one width, so the last row number is as wide
    // as any.
    for (let row = column ? 0 : cells.rows; row <= cells.rows; row++) {
      const { text, bold, italic } = at(column, row);
      if (text) widest = Math.max(widest, measure(text, { bold, italic }));
      if (row % 500 === 499) await pause();
    }
    left += Math.ceil(widest) + frame;
    columns.push(left);
    await pause();
  }
  const rowHeight = Math.ceil(lineHeight) + SHEET_PRINT.padY * 2 + 1;
  const rows = cells.rows + 1;
  return {
    columns,
    rowHeight,
    rows,
    // The last rules are drawn past the last cells.
    width: left + 1,
    height: rows * rowHeight + 1,
    cell: at,
  };
}
