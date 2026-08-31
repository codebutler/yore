// Retained Fieldset widget (#950).

import { RWidget } from "./widget.ts";

export class RFieldset extends RWidget {
  constructor() {
    super("fieldset");
    this.minW(0).semantics({ role: "group" });
  }
}
