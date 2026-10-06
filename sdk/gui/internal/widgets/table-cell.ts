// Retained TableCell widget (#950).

import { Widget } from "./widget.ts";

/**
 * One cell of a table row.
 *
 * @wren-control icon=plus-box size=80x24 min=16x16 event=Click
 * @wren-category Tables
 * @wren-container
 */
export class TableCell extends Widget {
  /** Makes a cell, with its text if one is given. */
  constructor(text?: string) {
    super("table-cell");
    if (text !== undefined) this.text(text);
  }

  /** Spans `value` columns. */
  columnSpan(value: number): this {
    return this.layout({ tableColumnSpan: Math.max(1, Math.floor(value)) });
  }
}
