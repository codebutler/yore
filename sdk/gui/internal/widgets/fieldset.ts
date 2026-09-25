// Retained Fieldset widget (#950).

import { Widget } from "./widget.ts";

export class Fieldset extends Widget {
  constructor() {
    super("fieldset");
    this.minW(0).semantics({ role: "group" });
  }
}
