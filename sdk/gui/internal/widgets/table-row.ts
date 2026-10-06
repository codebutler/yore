// Retained TableRow widget (#950).

import { Widget } from "./widget.ts";

/**
 * One row of a table.
 *
 * @wren-control icon=minus-box size=240x24 min=40x16 event=Click
 * @wren-category Tables
 * @wren-container
 */
export class TableRow extends Widget {
  /** Makes an empty row. */
  constructor() {
    super("table-row");
  }
}
