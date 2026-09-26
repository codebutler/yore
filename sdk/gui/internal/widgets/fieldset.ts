// Retained Fieldset widget (#950).

import { Widget } from "./widget.ts";

/**
 * A bordered group of related controls, with a Legend as its caption.
 */
export class Fieldset extends Widget {
  /** Makes an empty group. */
  constructor() {
    super("fieldset");
    this.minW(0).semantics({ role: "group" });
  }
}
