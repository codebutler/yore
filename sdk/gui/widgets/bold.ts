// Retained Bold widget (#950).

import { RLabel } from "./label.ts";

export class RBold extends RLabel {
  constructor(text?: string) {
    super(text);
    this.weight("bold");
  }
}
