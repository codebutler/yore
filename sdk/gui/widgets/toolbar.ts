// Retained Toolbar widget (#950).

import { RBox } from "./box.ts";

export class RToolbar extends RBox {
  constructor() {
    super("toolbar");
    this.semantics({ role: "toolbar" });
  }
}
