// Retained CodeBlock widget (#950).

import { Widget } from "./widget.ts";

export class CodeBlock extends Widget {
  constructor(text?: string) {
    super("code-block");
    // A preformatted block is monospace text: the system monospace face
    // unless its caller deliberately selects another family.
    this.mono();
    if (text !== undefined) this.text(text);
  }
}
