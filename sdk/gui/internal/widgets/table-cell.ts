// Retained TableCell widget (#950). A part of a Table, made only by its row
// (toolkit consolidation PR 5), so it is not a Toolbox control.

import { Widget } from "./widget.ts";

let make: (text?: string) => TableCell;

/** Makes a TableCell. Toolkit plumbing. */
export function makeTableCell(text?: string): TableCell {
  return make(text);
}

/**
 * One cell of a table row: made by its row (`cell()`).
 */
export class TableCell extends Widget {
  static {
    make = (text) => new TableCell(text);
  }

  /** Makes a cell, with its text if one is given. */
  private constructor(text?: string) {
    super("table-cell");
    if (text !== undefined) this.text(text);
  }

  /** Spans `value` columns. */
  columnSpan(value: number): this {
    return this.layout({ tableColumnSpan: Math.max(1, Math.floor(value)) });
  }
}
