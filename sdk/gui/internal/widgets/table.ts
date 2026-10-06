// Retained Table widget (#950).

import { Widget } from "./widget.ts";

/**
 * A table of rows and cells: TableHead and TableBody of TableRows of TableCells.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Table, TableBody, TableRow, TableCell
 * var t = Table.new().child(TableBody.new().child(TableRow.new().child(TableCell.new("1")).child(TableCell.new("2"))))
 * ```
 *
 * @wren-control icon=numbered-list size=240x120 min=40x30 event=Click
 * @wren-category Tables
 * @wren-container
 */
export class Table extends Widget {
  /** Makes an empty table. */
  constructor() {
    super("data-table");
  }

  /** Sizes columns by the first row alone (fast, predictable widths). */
  fixedLayout(): this {
    return this.layout({ tableLayout: "fixed" });
  }

  /** Shares one border between neighbouring cells. */
  borderCollapse(): this {
    return this.layout({ borderCollapse: true });
  }
}
