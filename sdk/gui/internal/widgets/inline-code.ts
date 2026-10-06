// Retained InlineCode widget (#950).

import { InlineText } from "./inline-text.ts";
import type { Run } from "../../styled-text.ts";
import { foregroundColor } from "./widget.ts";

/**
 * A run of code inside text, in the monospace face; `chip()` gives it a tinted box.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for InlineCode
 * var name = InlineCode.new("main.wren").chip()
 * ```
 *
 * @wren-control icon=hash size=110x20 min=16x12 rows=text event=Click
 * @wren-category Text
 */
export class InlineCode extends InlineText {
  /** Makes inline code from its text (or runs). */
  constructor(...parts: readonly (string | Run)[]) {
    super(...parts);
    this.mono();
  }

  /** Draws it in a small tinted, bordered box. */
  chip(): this {
    return this.inlineFlex()
      .padX(4)
      .rounded(2)
      .paintBackground(foregroundColor(0.08))
      .border(foregroundColor(0.12));
  }
}

/** Preformatted block content. Native element choice stays renderer-private. */
