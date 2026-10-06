// Retained PR-preview desktop watermark. Platform mounting owns its special
// placement before the window layer and canvas-host fixed-position fallback.

import { foregroundColor, Widget } from "./widget.ts";

export class PreviewStamp extends Widget {
  constructor(text: string) {
    super("preview-stamp");
    this.fixed()
      .left(14)
      .bottom(46)
      .noPointer()
      .noSelect()
      .align("left")
      .uiFont()
      .size(16)
      .lineHeight(1.25)
      .paintForeground(foregroundColor(0.55))
      .text(text);
  }
}
