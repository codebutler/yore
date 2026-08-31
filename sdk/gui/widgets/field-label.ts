// Retained FieldLabel widget (#950).

import { RWidget } from "./widget.ts";

export class RFieldLabel extends RWidget {
  constructor(text?: string) {
    super("field-label");
    if (text !== undefined) this.text(text);
  }
}
