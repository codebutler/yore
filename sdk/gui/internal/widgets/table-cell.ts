import type { LayoutState, PaintState } from "../../../platform/renderer/types.ts";
import { cellLayout, tablePaint } from "./table-values.ts";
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

  protected override paint(changes: Partial<PaintState>): this {
    return super.paint(tablePaint(this, changes));
  }

  protected override layout(changes: Partial<LayoutState>): this {
    return super.layout(cellLayout(this, changes));
  }

  /** Makes a cell, with its text if one is given. */
  private constructor(text?: string) {
    super("box");
    this.semantics({ role: "cell" });
    // A changed intrinsic column can leave the row and table sizes unchanged.
    // Cell resize receipts still reach the table's sizing pass.
    this.onResize(() => {});
    this.relative();
    this.layout({ verticalAlignment: "middle", minWidth: { unit: "px", value: 0 } });
    if (text !== undefined) this.text(text);
  }

  /** Spans `value` columns. */
  columnSpan(value: number): this {
    return this.layout({ columnSpan: Math.max(1, Math.floor(value)) });
  }
}
