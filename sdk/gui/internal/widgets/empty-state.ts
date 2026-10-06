// Retained EmptyState widget (#950).

import { Label } from "./label.ts";
import { insets, foregroundColor } from "./widget.ts";

/** Where an empty-state note sits: in the flow ("inline"), or over its
 *  parent, centred ("overlay", "padded-overlay" with more room). */
export type EmptyStateVariant = "inline" | "overlay" | "padded-overlay";

/** How an empty-state note is placed. */
export interface EmptyStateOptions {
  /** Centre it over its parent (the "overlay" variant). */
  readonly overlay?: boolean;
  /** Where it sits; wins over `overlay`. */
  readonly variant?: EmptyStateVariant;
}

/**
 * The dim, italic note an empty list or pane shows ("No tasks yet").
 *
 * @example
 * ```wren
 * import "gui/status" for EmptyState
 * var none = EmptyState.new("Nothing here yet.")
 * ```
 *
 * @wren-control icon=note size=200x40 min=40x16 event=Click
 * @wren-category Status
 */
export class EmptyState extends Label {
  /** Makes a note with its text; with no text it centres itself over its parent. */
  constructor(text?: string, opts: EmptyStateOptions = {}) {
    super(...(text === undefined ? [] : [text]));
    const variant =
      opts.variant ?? (opts.overlay ? "overlay" : text === undefined ? "padded-overlay" : "inline");
    this.italic().textAlign("center").noPointer();
    if (variant === "padded-overlay") {
      this.paintForeground(foregroundColor(0.5))
        .padding(20)
        .layout({ position: "absolute", inset: insets(0) })
        .flexCol()
        .items("center")
        .justify("center");
    } else if (variant === "overlay") {
      this.paintForeground(foregroundColor(0.55)).size(13);
      this.layout({ position: "absolute", inset: insets(0) })
        .flexCol()
        .items("center")
        .justify("center");
    } else {
      this.paintForeground(foregroundColor(0.55)).size(13).padY(18).padX(14);
    }
  }
}
