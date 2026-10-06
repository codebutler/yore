// sheet.ts — the toolkit's spreadsheet widget, a Wren module of its own
// ("gui/sheet") so a program that does not use it does not compile its
// document vocabulary. TypeScript imports it from toolkit.ts, which
// re-exports this file.

/**
 * A spreadsheet grid: `Sheet`, which shows a document of cells, column widths, row heights and images, and reports edits, selection, fills and image actions for the program to apply.
 *
 * @example
 * ```wren
 * import "gui/sheet" for Sheet
 * var grid = Sheet.new()
 * ```
 *
 * @example
 * ```ts
 * import { Sheet } from "../../sdk/gui/toolkit.ts";
 * const grid = new Sheet().editable(true);
 * ```
 *
 * @wren-service
 */
export {
  Sheet,
  type SheetAction,
  type SheetCell,
  type SheetCellCommit,
  type SheetCellValue,
  type SheetClear,
  type SheetDocument,
  type SheetFill,
  type SheetHistoryAction,
  type SheetHistoryRequest,
  type SheetImage,
  type SheetImageAction,
  type SheetPosition,
  type SheetResize,
  type SheetSelection,
  type SheetSelectionChange,
} from "./internal/widgets/sheet.ts";
