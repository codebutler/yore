// Retained Bold widget (#950).

import { RLabel } from "./label.ts";

export class RBold extends RLabel {
  constructor(text?: string) {
    super(text, "text-run");
    this.weight("bold");
  }
}
