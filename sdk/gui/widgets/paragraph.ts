// Retained paragraph widget (#950).

import { RWidget } from "./widget.ts";

export class RParagraph extends RWidget {
  constructor(text?: string) {
    super("paragraph");
    if (text !== undefined) this.text(text);
  }
}
