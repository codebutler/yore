// Retained InlineCode widget (#950).

import { Label } from "./label.ts";
import { foregroundColor } from "./widget.ts";

export class InlineCode extends Label {
  constructor(text?: string) {
    super(text, "text-run");
    this.mono();
  }

  chip(): this {
    return this.inlineFlex()
      .padX(4)
      .rounded(2)
      .bg(foregroundColor(0.08))
      .border(foregroundColor(0.12));
  }
}

/** Preformatted block content. Native element choice stays renderer-private. */
