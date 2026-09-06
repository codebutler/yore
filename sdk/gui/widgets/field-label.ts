// Retained FieldLabel widget (#950).

import { Widget } from "./widget.ts";

export class FieldLabel extends Widget {
  constructor(text?: string) {
    super("field-label");
    if (text !== undefined) this.text(text);
  }
}
