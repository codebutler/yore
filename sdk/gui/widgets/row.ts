// Retained Row widget (#950).

import { RWidget } from "./widget.ts";

export class RRow extends RWidget {
  constructor() {
    super("row");
    this.flexRow();
  }
}
