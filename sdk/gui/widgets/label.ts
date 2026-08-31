// Retained Label widget (#950).

import { RWidget } from "./widget.ts";

export class RLabel extends RWidget {
  constructor(text?: string, kind: "label" | "text-run" = "label") {
    super(kind);
    if (text !== undefined) this.text(text);
  }
}
