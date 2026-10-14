// Retained TableHead widget (#950). A part of a Table, made only by the table
// and its parts (toolkit consolidation PR 5), so it is not a Toolbox control.

import { Widget } from "./widget.ts";
import { makeTableRow, type TableRow } from "./table-row.ts";

let make: () => TableHead;

/** Makes a TableHead. Toolkit plumbing. */
export function makeTableHead(): TableHead {
  return make();
}

/**
 * The header rows of a table: made by its table (`Table.head()`).
 */
export class TableHead extends Widget {
  static {
    make = () => new TableHead();
  }

  /** Makes an empty header. */
  private constructor() {
    super("box");
    this.semantics({ role: "rowgroup" });
  }

  /** Adds a row at the end and gives it back. */
  row(): TableRow {
    const row = makeTableRow();
    this.child(row);
    return row;
  }
}
