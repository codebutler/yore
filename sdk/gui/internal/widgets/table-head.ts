// Retained TableHead widget (#950).

import { Widget } from "./widget.ts";

/**
 * The header rows of a table.
 *
 * @wren-control icon=arrow-bar-up size=240x24 min=40x16 event=Click
 * @wren-category Tables
 * @wren-container
 */
export class TableHead extends Widget {
  /** Makes an empty header. */
  constructor() {
    super("table-head");
  }
}
