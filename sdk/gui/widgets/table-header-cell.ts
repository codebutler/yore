// Retained TableHeaderCell widget (#950).

import { RWidget } from "./widget.ts";

export class RTableHeaderCell extends RWidget {
  constructor(text?: string) {
    super("table-header-cell");
    if (text !== undefined) this.text(text);
  }
}
