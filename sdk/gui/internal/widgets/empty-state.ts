// Retained EmptyState widget (#950).

import { Label } from "./label.ts";
import { insets, foregroundColor } from "./widget.ts";

export type EmptyStateVariant = "inline" | "overlay" | "padded-overlay";

export class EmptyState extends Label {
  constructor(text?: string, opts: { overlay?: boolean; variant?: EmptyStateVariant } = {}) {
    super(...(text === undefined ? [] : [text]));
    const variant =
      opts.variant ?? (opts.overlay ? "overlay" : text === undefined ? "padded-overlay" : "inline");
    this.italic().textAlign("center").noPointer();
    if (variant === "padded-overlay") {
      this.color(foregroundColor(0.5))
        .padding(20)
        .layout({ position: "absolute", inset: insets(0) })
        .flexCol()
        .items("center")
        .justify("center");
    } else if (variant === "overlay") {
      this.color(foregroundColor(0.55)).size(13);
      this.layout({ position: "absolute", inset: insets(0) })
        .flexCol()
        .items("center")
        .justify("center");
    } else {
      this.color(foregroundColor(0.55)).size(13).padY(18).padX(14);
    }
  }
}
