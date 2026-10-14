// Retained PR-preview desktop watermark: a surface on the desktop layer,
// beneath every window, in the bottom-left corner. Each renderer places it.

import { Color } from "../../../std/color.ts";
import { Z_LAYERS } from "../../../platform/z-bands.ts";
import { Surface } from "./surface.ts";
import { foregroundColor } from "./widget.ts";

export class PreviewStamp extends Surface {
  constructor(text: string) {
    super({ shadow: false, layer: "desktop" });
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
