import type { LayoutState, PaintState } from "../../../platform/renderer/types.ts";
import { cellLayout, tablePaint } from "./table-values.ts";
// Retained TableHeaderCell widget (#950). A part of a Table, made only by its row
// (toolkit consolidation PR 5), so it is not a Toolbox control.

import { Widget } from "./widget.ts";

let make: (text?: string) => TableHeaderCell;

/** Makes a TableHeaderCell. Toolkit plumbing. */
export function makeTableHeaderCell(text?: string): TableHeaderCell {
  return make(text);
}

/**
 * A header cell, the caption of a column (or row): made by its row (`headerCell()`).
 */
export class TableHeaderCell extends Widget {
  static {
    make = (text) => new TableHeaderCell(text);
  }

  protected override paint(changes: Partial<PaintState>): this {
    return super.paint(tablePaint(this, changes));
  }

  protected override layout(changes: Partial<LayoutState>): this {
    return super.layout(cellLayout(this, changes));
  }

  /** Makes a header cell, with its text if one is given. */
  private constructor(text?: string) {
    super("box");
    this.semantics({ role: "columnheader" });
    this.weight("bold").align("center");
    // A changed intrinsic column can leave the row and table sizes unchanged.
    // Cell resize receipts still reach the table's sizing pass.
    this.onResize(() => {});
    this.relative();
    this.layout({ verticalAlignment: "middle", minWidth: { unit: "px", value: 0 } });
    if (text !== undefined) this.text(text);
  }

  /** Draws it as a data grid's column header (with the sort affordance when `sortable`). */
  dataHeader(sortable = false): this {
    return this.paint({ recipe: sortable ? "data-table-header-sortable" : "data-table-header" });
  }
}
