// Retained IconGrid label widget (#950).

import { RWidget } from "./widget.ts";

/** A tile label with a stable semantic marker for inline editing. */
export class RIconGridLabel extends RWidget {
  constructor(text?: string) {
    super("icon-grid-label");
    if (text !== undefined) this.text(text);
  }
}
