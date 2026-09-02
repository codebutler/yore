// Retained Label widget (#950).

import { Widget } from "./widget.ts";

export class Label extends Widget {
  constructor(text?: string, kind: "label" | "text-run" = "label") {
    super(kind);
    if (text !== undefined) this.text(text);
  }
}
