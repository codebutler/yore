// Retained paragraph widget (#950).

import { Widget } from "./widget.ts";

export class Paragraph extends Widget {
  constructor(text?: string) {
    super("paragraph");
    if (text !== undefined) this.text(text);
  }
}
