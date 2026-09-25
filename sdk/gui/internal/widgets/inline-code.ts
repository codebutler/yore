// Retained InlineCode widget (#950).

import { InlineText } from "./inline-text.ts";
import type { Run } from "../../styled-text.ts";
import { foregroundColor } from "./widget.ts";

export class InlineCode extends InlineText {
  constructor(...parts: readonly (string | Run)[]) {
    super(...parts);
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
