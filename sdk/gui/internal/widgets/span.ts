// Retained Span widget (#950).

import { InlineText } from "./inline-text.ts";
import type { Run } from "../../styled-text.ts";

/**
 * A run of text inside a line.
 */
export class Span extends InlineText {
  /** Makes a run of text from strings and runs, in order. */
  constructor(...parts: readonly (string | Run)[]) {
    super(...parts);
  }
}
