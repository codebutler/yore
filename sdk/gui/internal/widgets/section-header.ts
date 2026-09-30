// Retained SectionHeader widget (#950).

import type { Color } from "../../../std/color.ts";
import { Label } from "./label.ts";
import { foregroundColor } from "./widget.ts";

/**
 * The small uppercase caption over a group, a list or a panel section.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for SectionHeader
 * var head = SectionHeader.new("Recent").divider()
 * ```
 *
 * @wren-control icon=section size=160x18 min=20x12 event=Click
 * @wren-category Text
 */
export class SectionHeader extends Label {
  /** Makes a caption, with its text if one is given. */
  constructor(text?: string) {
    super(...(text === undefined ? [] : [text]));
    this.size(12).uppercase().letterSpacing(0.06).paintForeground(foregroundColor(0.55));
  }

  /** Adds a hairline under the caption. */
  divider(color: Color = foregroundColor(0.12)): this {
    return this.borderBottom(color);
  }
}
