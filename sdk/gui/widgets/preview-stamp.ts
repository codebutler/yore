// Retained PR-preview desktop watermark. Platform mounting owns its special
// placement before the window layer and canvas-host fixed-position fallback.

import { rForeground, RWidget } from "./widget.ts";

export class RPreviewStamp extends RWidget {
  constructor(text: string) {
    super("preview-stamp");
    this.fixed()
      .left(14)
      .bottom(46)
      .noPointer()
      .noSelect()
      .align("left")
      .mono()
      .size(16)
      .lineHeight(1.25)
      .color(rForeground(0.55))
      .text(text);
  }
}
