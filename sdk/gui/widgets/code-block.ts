// Retained CodeBlock widget (#950).

import { RWidget } from "./widget.ts";

export class RCodeBlock extends RWidget {
  constructor(text?: string) {
    super("code-block");
    // Match the public CodeBlock contract: a preformatted block inherits the
    // app UI face unless its caller deliberately selects a code/mono family.
    this.uiFont();
    if (text !== undefined) this.text(text);
  }
}
