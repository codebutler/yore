// Retained Column widget (#950).

import { Widget } from "./widget.ts";

export class Column extends Widget {
  constructor() {
    super("column");
    this.flexCol();
  }
}
