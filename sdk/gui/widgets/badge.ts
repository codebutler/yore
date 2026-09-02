// Retained Badge widget (#950).

import { Widget, accentColor, foregroundColor } from "./widget.ts";

export class Badge extends Widget {
  constructor(text?: string) {
    super("badge");
    this.rounded(8).padX(5).padY(0).size(11).bg(accentColor(0.25)).color(foregroundColor());
    if (text !== undefined) this.text(text);
  }
}
