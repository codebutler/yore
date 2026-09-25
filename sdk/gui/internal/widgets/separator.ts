// Retained Separator widget (#950).

import { Widget } from "./widget.ts";

export class Separator extends Widget {
  constructor() {
    super("separator");
    this.semantics({ role: "separator" });
  }
}
