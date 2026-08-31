// Retained Separator widget (#950).

import { RWidget } from "./widget.ts";

export class RSeparator extends RWidget {
  constructor() {
    super("separator");
    this.semantics({ role: "separator" });
  }
}
