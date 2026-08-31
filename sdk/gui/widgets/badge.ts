// Retained Badge widget (#950).

import { RWidget, rAccent, rForeground } from "./widget.ts";

export class RBadge extends RWidget {
  constructor(text?: string) {
    super("badge");
    this.rounded(8).padX(5).padY(0).size(11).bg(rAccent(0.25)).color(rForeground());
    if (text !== undefined) this.text(text);
  }
}
