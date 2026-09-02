// Retained Legend widget (#950).

import { Widget } from "./widget.ts";

export class Legend extends Widget {
  constructor(text?: string) {
    super("legend");
    if (text !== undefined) this.text(text);
  }
}
