// Retained TableHeaderCell widget (#950).

import { Widget } from "./widget.ts";

export class TableHeaderCell extends Widget {
  constructor(text?: string) {
    super("table-header-cell");
    if (text !== undefined) this.text(text);
  }

  dataHeader(sortable = false): this {
    return this.paint({ recipe: sortable ? "data-table-header-sortable" : "data-table-header" });
  }
}
