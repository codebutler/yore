// Retained Row widget (#950).

import { Widget } from "./widget.ts";

/**
 * A container that lays its children out left to right.
 */
export class Row extends Widget {
  /** Makes an empty row. */
  constructor() {
    super("row");
    this.flexRow();
  }
}
