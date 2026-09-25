// Retained Span widget (#950).

import { Label } from "./label.ts";

/**
 * A run of text inside a line.
 */
export class Span extends Label {
  /** Makes a run of text. */
  constructor(text?: string) {
    super(text, "text-run");
  }
}
