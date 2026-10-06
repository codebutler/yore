// Retained Legend widget (#950).

import { Widget } from "./widget.ts";

/**
 * The caption of a Fieldset.
 *
 * @wren-control icon=bookmark size=80x20 min=10x10 rows=text event=Click
 * @wren-category Text
 */
export class Legend extends Widget {
  /** Makes a caption. */
  constructor(text?: string) {
    super("legend");
    if (text !== undefined) this.text(text);
  }
}
