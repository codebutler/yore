// Retained PR-preview desktop watermark. Platform mounting owns its special
// placement before the window layer and canvas-host fixed-position fallback.

import { Color } from "../../../std/color.ts";
import { Z_LAYERS } from "../../../platform/z-bands.ts";
import { foregroundColor, Widget } from "./widget.ts";

export class PreviewStamp extends Widget {
  constructor(text: string) {
    super("preview-stamp");
    this.fixed()
      .left(14)
      .bottom(46)
      .z(Z_LAYERS.desktop)
      .noPointer()
      .noSelect()
      .align("left")
      .uiFont()
      .size(16)
      .lineHeight(1.25)
      .paintForeground(foregroundColor(0.55))
      .textShadow(Color.background.withOpacity(0.5), 0, 1, 0)
      .text(text);
  }
}
