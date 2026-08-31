// Retained Text widget (#950).

import { RWidget } from "./widget.ts";

export class RText extends RWidget {
  constructor(text?: string) {
    super("text");
    if (text !== undefined) this.text(text);
  }
}
