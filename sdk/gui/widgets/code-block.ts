// Retained CodeBlock widget (#950).

import { RWidget } from "./widget.ts";

export class RCodeBlock extends RWidget {
  constructor(text?: string) {
    super("code-block");
    if (text !== undefined) this.text(text);
  }
}
