// Retained Text widget (#950).

import { Widget } from "./widget.ts";

export class Text extends Widget {
  constructor(text?: string) {
    super("text");
    if (text !== undefined) this.text(text);
  }
}
