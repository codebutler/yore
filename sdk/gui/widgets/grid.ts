// Retained Grid widget (#950).

import { RWidget } from "./widget.ts";

export class RGrid extends RWidget {
  constructor(columns = 1) {
    super("grid");
    this.layout({ mode: "grid", columns });
  }
}
