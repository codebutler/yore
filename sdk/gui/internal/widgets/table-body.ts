// Retained TableBody widget (#950). A part of a Table, made only by the table
// and its parts (toolkit consolidation PR 5), so it is not a Toolbox control.

import { Widget } from "./widget.ts";
import { makeTableRow, type TableRow } from "./table-row.ts";

let make: () => TableBody;

/** Makes a TableBody. Toolkit plumbing. */
export function makeTableBody(): TableBody {
  return make();
}

/**
 * The body rows of a table: made by its table (`Table.body()`).
 */
export class TableBody extends Widget {
  static {
    make = () => new TableBody();
  }

  /** Makes an empty body. */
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
