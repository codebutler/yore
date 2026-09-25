// Retained Row widget (#950).

import { Widget } from "./widget.ts";

export class Row extends Widget {
  constructor() {
    super("row");
    this.flexRow();
  }
}
