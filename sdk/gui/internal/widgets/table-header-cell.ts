// Retained TableHeaderCell widget (#950). A part of a Table, made only by its row
// (toolkit consolidation PR 5), so it is not a Toolbox control.

import { Widget } from "./widget.ts";

let make: (text?: string) => TableHeaderCell;

/** Makes a TableHeaderCell. Toolkit plumbing. */
export function makeTableHeaderCell(text?: string): TableHeaderCell {
  return make(text);
}

/**
 * A header cell, the caption of a column (or row): made by its row (`headerCell()`).
 */
export class TableHeaderCell extends Widget {
  static {
    make = (text) => new TableHeaderCell(text);
  }

  /** Makes a header cell, with its text if one is given. */
  private constructor(text?: string) {
    super("table-header-cell");
    if (text !== undefined) this.text(text);
  }

  /** Draws it as a data grid's column header (with the sort affordance when `sortable`). */
  dataHeader(sortable = false): this {
    return this.paint({ recipe: sortable ? "data-table-header-sortable" : "data-table-header" });
  }
}
