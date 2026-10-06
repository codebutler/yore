// Retained paragraph widget (#950).

import { Widget } from "./widget.ts";

/**
 * A paragraph of text.
 *
 * @wren-control icon=text-align-justify size=200x60 min=20x14 rows=text::multiline event=Click
 * @wren-category Text
 */
export class Paragraph extends Widget {
  /** Makes a paragraph with its text. */
  constructor(text?: string) {
    super("paragraph");
    if (text !== undefined) this.text(text);
  }
}
