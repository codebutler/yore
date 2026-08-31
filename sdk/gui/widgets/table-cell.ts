// Retained TableCell widget (#950).

import { RWidget } from "./widget.ts";

export class RTableCell extends RWidget {
  constructor(text?: string) {
    super("table-cell");
    if (text !== undefined) this.text(text);
  }

  columnSpan(value: number): this {
    return this.layout({ tableColumnSpan: Math.max(1, Math.floor(value)) });
  }
}
