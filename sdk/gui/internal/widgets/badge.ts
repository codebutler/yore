// Retained Badge widget (#950).

import { Widget, accentColor, foregroundColor } from "./widget.ts";

/**
 * A small rounded pill for a count or a status ("3", "new").
 *
 * @example
 * ```wren
 * import "gui/status" for Badge
 * var unread = Badge.new("12")
 * System.print(unread.text) //> 12
 * ```
 *
 * @wren-control icon=circle size=28x16 min=12x12 event=Click
 * @wren-category Status
 */
export class Badge extends Widget {
  /** Makes a badge, with its text if one is given. */
  constructor(text?: string) {
    super("badge");
    this.rounded(8)
      .padX(5)
      .padY(0)
      .size(11)
      .paintBackground(accentColor(0.25))
      .paintForeground(foregroundColor());
    if (text !== undefined) this.text(text);
  }
}
