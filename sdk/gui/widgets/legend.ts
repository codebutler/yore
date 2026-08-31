// Retained Legend widget (#950).

import { RWidget } from "./widget.ts";

export class RLegend extends RWidget {
  constructor(text?: string) {
    super("legend");
    if (text !== undefined) this.text(text);
  }
}
