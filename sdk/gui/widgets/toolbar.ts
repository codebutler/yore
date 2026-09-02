// Retained Toolbar widget (#950).

import { Box } from "./box.ts";

export class Toolbar extends Box {
  constructor() {
    super("toolbar");
    this.semantics({ role: "toolbar" });
  }
}
