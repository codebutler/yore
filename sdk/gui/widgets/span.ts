// Retained Span widget (#950).

import { RLabel } from "./label.ts";

export class RSpan extends RLabel {
  constructor(text?: string) {
    super(text, "text-run");
  }
}
