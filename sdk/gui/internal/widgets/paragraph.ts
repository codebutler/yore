// Retained paragraph widget (#950).

import { Widget } from "./widget.ts";

/**
 * A paragraph of text.
 */
export class Paragraph extends Widget {
  /** Makes a paragraph with its text. */
  constructor(text?: string) {
    super("paragraph");
    if (text !== undefined) this.text(text);
  }
}
