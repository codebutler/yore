// Retained Grid widget (#950).

import { Widget } from "./widget.ts";

export class Grid extends Widget {
  constructor(columns = 1) {
    super("grid");
    this.layout({ mode: "grid", columns });
  }
}
