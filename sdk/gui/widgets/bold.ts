// Retained Bold widget (#950).

import { Label } from "./label.ts";

export class Bold extends Label {
  constructor(text?: string) {
    super(text, "text-run");
    this.weight("bold");
  }
}
