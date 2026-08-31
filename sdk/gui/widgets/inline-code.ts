// Retained InlineCode widget (#950).

import { RLabel } from "./label.ts";
import { rForeground } from "./widget.ts";

export class RInlineCode extends RLabel {
  constructor(text?: string) {
    super(text, "text-run");
    this.mono();
  }

  chip(): this {
    return this.inlineFlex().padX(4).rounded(2).bg(rForeground(0.08)).border(rForeground(0.12));
  }
}

/** Preformatted block content. Native element choice stays renderer-private. */
