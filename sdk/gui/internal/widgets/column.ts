// Retained Column widget (#950).

import { Widget } from "./widget.ts";

/**
 * A container that lays its children out top to bottom.
 */
export class Column extends Widget {
  /** Makes an empty column. */
  constructor() {
    super("column");
    this.flexCol();
  }
}
