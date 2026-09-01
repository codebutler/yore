// Retained EmptyState widget (#950).

import { RLabel } from "./label.ts";
import { insets, rForeground } from "./widget.ts";

export type REmptyStateVariant = "inline" | "overlay" | "padded-overlay";

export class REmptyState extends RLabel {
  constructor(text?: string, opts: { overlay?: boolean; variant?: REmptyStateVariant } = {}) {
    super(text);
    const variant =
      opts.variant ?? (opts.overlay ? "overlay" : text === undefined ? "padded-overlay" : "inline");
    this.italic().textAlign("center").noPointer();
    if (variant === "padded-overlay") {
      this.color(rForeground(0.5))
        .padding(20)
        .layout({ position: "absolute", inset: insets(0) })
        .flexCol()
        .items("center")
        .justify("center");
    } else if (variant === "overlay") {
      this.color(rForeground(0.55)).size(13);
      this.layout({ position: "absolute", inset: insets(0) })
        .flexCol()
        .items("center")
        .justify("center");
    } else {
      this.color(rForeground(0.55)).size(13).padY(18).padX(14);
    }
  }
}
