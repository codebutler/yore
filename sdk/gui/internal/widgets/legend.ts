// Retained Legend widget (#950).

import { Widget } from "./widget.ts";

/**
 * The caption of a Fieldset.
 */
export class Legend extends Widget {
  /** Makes a caption. */
  constructor(text?: string) {
    super("legend");
    if (text !== undefined) this.text(text);
  }
}
