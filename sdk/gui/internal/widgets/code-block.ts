// Retained CodeBlock widget (#950).

import { Widget } from "./widget.ts";

/**
 * A preformatted block of code or fixed-width text, in the monospace face.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for CodeBlock
 * var listing = CodeBlock.new("System.print(1)")
 * ```
 *
 * @wren-control icon=script size=240x80 min=40x20 rows=text::multiline event=Click
 * @wren-category Text
 */
export class CodeBlock extends Widget {
  /** Makes a block, with its text if one is given. */
  constructor(text?: string) {
    super("code-block");
    // A preformatted block is monospace text: the system monospace face
    // unless its caller deliberately selects another family.
    this.mono();
    if (text !== undefined) this.text(text);
  }
}
