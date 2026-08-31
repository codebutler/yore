// Retained Column widget (#950).

import { RWidget } from "./widget.ts";

export class RColumn extends RWidget {
  constructor() {
    super("column");
    this.flexCol();
  }
}
