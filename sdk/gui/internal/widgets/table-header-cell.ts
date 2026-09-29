// Retained TableHeaderCell widget (#950).

import { Widget } from "./widget.ts";

/**
 * A header cell: the caption of a column (or row).
 *
 * @wren-control icon=text-align-top size=80x24 min=16x16 event=Click
 * @wren-category Tables
 * @wren-container
 */
export class TableHeaderCell extends Widget {
  /** Makes a header cell, with its text if one is given. */
  constructor(text?: string) {
    super("table-header-cell");
    if (text !== undefined) this.text(text);
  }

  /** Draws it as a data grid's column header (with the sort affordance when `sortable`). */
  dataHeader(sortable = false): this {
    return this.paint({ recipe: sortable ? "data-table-header-sortable" : "data-table-header" });
  }
}
