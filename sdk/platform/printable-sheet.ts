// A sheet as it goes on paper: its cells with their column letters and row
// numbers, as values. The browser draws one as a table and a Skia host draws
// it itself (`renderer/sheet-pages.ts`), so both print the same cells, texts
// and sizes.

import { propertyAt } from "../std/record.ts";

export interface PrintableSheetCell {
  readonly v?: string | number | boolean | null;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly align?: "left" | "center" | "right";
  readonly fmt?: "number" | "currency" | "percent";
}

export interface PrintableSheet {
  /** Cells by address ("B12"). */
  readonly cells: Readonly<Record<string, PrintableSheetCell>>;
}

/** The size of the type, and a cell's padding, CSS px. */
export const SHEET_PRINT = {
  size: 12,
  padX: 8,
  padY: 3,
  ink: "#111",
  headerFill: "#eee",
  headerRule: "#999",
  rule: "#ccc",
  empty: { text: "(empty sheet)", ink: "#777", padX: 10, padY: 6 },
} as const;

/** Column 1 is "A", 27 is "AA". */
export function sheetColumnName(column: number): string {
  let result = "";
  for (let value = column; value > 0; value = Math.floor((value - 1) / 26)) {
    result = String.fromCharCode(65 + ((value - 1) % 26)) + result;
  }
  return result;
}

export function sheetCellText(cell: PrintableSheetCell | undefined): string {
  if (!cell || cell.v == null) return "";
  if (typeof cell.v === "boolean") return cell.v ? "TRUE" : "FALSE";
  if (typeof cell.v !== "number" || !Number.isFinite(cell.v)) return String(cell.v);
  if (cell.fmt === "currency") {
    return (
      "$" + cell.v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    );
  }
  if (cell.fmt === "percent") {
    return (cell.v * 100).toLocaleString(undefined, { maximumFractionDigits: 2 }) + "%";
  }
  if (cell.fmt === "number") {
    return cell.v.toLocaleString(undefined, { maximumFractionDigits: 10 });
  }
  return String(cell.v);
}

export function sheetCellAlign(cell: PrintableSheetCell): "left" | "center" | "right" {
  return cell.align || (typeof cell.v === "number" ? "right" : "left");
}

/** What is printed: columns 1…`columns` and rows 1…`rows` (none of either
 *  for an empty sheet), and the cell at each. */
export function printableCells(sheet: PrintableSheet) {
  const cells: Record<string, PrintableSheetCell> = {};
  let columns = 0;
  let rows = 0;
  for (const [address, cell] of Object.entries(sheet.cells)) {
    const at = address.toUpperCase();
    cells[at] = cell;
    const match = /^([A-Z]+)(\d+)$/.exec(at);
    if (!match) continue;
    const [, letters = "", digits = ""] = match;
    let column = 0;
    for (const character of letters) column = column * 26 + character.charCodeAt(0) - 64;
    columns = Math.max(columns, column);
    rows = Math.max(rows, Number(digits));
  }
  return {
    columns,
    rows,
    cell: (column: number, row: number): PrintableSheetCell | undefined =>
      propertyAt(cells, sheetColumnName(column) + String(row)),
  };
}
