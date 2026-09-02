// Retained IconGrid label widget (#950).

import { Widget } from "./widget.ts";

/** A tile label with a stable semantic marker for inline editing. */
export class IconGridLabel extends Widget {
  constructor(text?: string) {
    super("icon-grid-label");
    if (text !== undefined) this.text(text);
  }
}
