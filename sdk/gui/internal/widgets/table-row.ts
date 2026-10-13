import type { PaintState } from "../../../platform/renderer/types.ts";
import { tablePaint } from "./table-values.ts";
// Retained TableRow widget (#950). A part of a Table, made only by the table
// and its parts (toolkit consolidation PR 5), so it is not a Toolbox control.

import { Widget } from "./widget.ts";
import { makeTableCell, type TableCell } from "./table-cell.ts";
import { makeTableHeaderCell, type TableHeaderCell } from "./table-header-cell.ts";

let make: () => TableRow;

/** Makes a TableRow. Toolkit plumbing. */
export function makeTableRow(): TableRow {
  return make();
}

/**
 * One row of a table: made by its head or body (`row()`).
 */
export class TableRow extends Widget {
  static {
    make = () => new TableRow();
  }

  protected override paint(changes: Partial<PaintState>): this {
    return super.paint(tablePaint(this, changes));
  }

  /** Makes an empty row. */
  private constructor() {
    super("box");
    this.semantics({ role: "row" });
    // Intrinsic grid sizing reports to the owning Table through bubbling resize.
    this.onResize(() => {});
  }

  /** Adds a cell at the end (with its text, if given) and gives it back. */
  cell(text?: string): TableCell {
    const cell = makeTableCell(text);
    this.child(cell);
    return cell;
  }

  /** Adds a header cell at the end (with its text, if given) and gives it back. */
  headerCell(text?: string): TableHeaderCell {
    const cell = makeTableHeaderCell(text);
    this.child(cell);
    return cell;
  }
}
