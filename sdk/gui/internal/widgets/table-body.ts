// Retained TableBody widget (#950).

import { Widget } from "./widget.ts";

/**
 * The body rows of a table.
 *
 * @wren-control icon=section-copy size=240x80 min=40x20 event=Click
 * @wren-category Tables
 * @wren-container
 */
export class TableBody extends Widget {
  /** Makes an empty body. */
  constructor() {
    super("table-body");
  }
}
