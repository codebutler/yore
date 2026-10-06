// Retained Span widget (#950).

import { InlineText } from "./inline-text.ts";
import type { Run } from "../../styled-text.ts";

/**
 * A run of text inside a line.
 *
 * @wren-control icon=text-align-left size=80x20 min=10x10 rows=text event=Click
 * @wren-category Text
 */
export class Span extends InlineText {
  /** Makes a run of text from strings and runs, in order. */
  constructor(...parts: readonly (string | Run)[]) {
    super(...parts);
  }
}
