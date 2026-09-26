// Retained Heading widget (#950).

import { Widget } from "./widget.ts";

/**
 * A heading, level 1 (largest) to 6.
 *
 * @wren-control icon=bold-solid size=160x28 min=20x14 rows=text event=Click
 * @wren-category Text
 */
export class Heading extends Widget {
  /** Makes a heading of a level (1 to 6), with its text. */
  constructor(level: 1 | 2 | 3 | 4 | 5 | 6 = 2, text?: string) {
    super("heading");
    this.content({ headingLevel: level }).semantics({ role: "heading" });
    if (text !== undefined) this.text(text);
  }
}
