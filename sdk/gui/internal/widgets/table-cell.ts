// Retained TableCell widget (#950).

import { Widget } from "./widget.ts";

export class TableCell extends Widget {
  constructor(text?: string) {
    super("table-cell");
    if (text !== undefined) this.text(text);
  }

  columnSpan(value: number): this {
    return this.layout({ tableColumnSpan: Math.max(1, Math.floor(value)) });
  }
}
