// Retained Bold widget (#950).

import { InlineText } from "./inline-text.ts";
import type { Run } from "../../styled-text.ts";

/**
 * Bold text inside a line of text.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Bold
 * var b = Bold.new("Warning:")
 * ```
 *
 * @wren-control icon=bold-solid size=80x20 min=16x12 rows=text event=Click
 * @wren-category Text
 */
export class Bold extends InlineText {
  /** Makes bold text from its text (or runs). */
  constructor(...parts: readonly (string | Run)[]) {
    super(...parts);
    this.weight("bold");
  }
}
