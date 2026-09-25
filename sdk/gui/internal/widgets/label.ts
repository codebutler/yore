// Retained Label widget (#950).

import { Widget } from "./widget.ts";

/**
 * A line (or paragraph) of text.
 */
export class Label extends Widget {
  /** Makes a label with its text. */
  constructor(text?: string, kind: "label" | "text-run" = "label") {
    super(kind);
    if (text !== undefined) this.text(text);
  }
}
