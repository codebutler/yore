// Retained EmptyState widget (#950).

import { RLabel } from "./label.ts";
import { insets, rForeground } from "./widget.ts";

export class REmptyState extends RLabel {
  constructor(text?: string, opts: { overlay?: boolean } = {}) {
    super(text);
    this.italic().color(rForeground(0.55)).size(13).textAlign("center").noPointer();
    if (opts.overlay) {
      this.layout({ position: "absolute", inset: insets(0) })
        .flexCol()
        .items("center")
        .justify("center");
    } else {
      this.padY(18).padX(14);
    }
  }
}
