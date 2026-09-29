// Retained SectionHeader widget (#950).

import type { Color } from "../../../std/color.ts";
import { Label } from "./label.ts";
import { foregroundColor } from "./widget.ts";

export class SectionHeader extends Label {
  constructor(text?: string) {
    super(...(text === undefined ? [] : [text]));
    this.size(12).uppercase().letterSpacing(0.06).color(foregroundColor(0.55));
  }

  divider(color: Color = foregroundColor(0.12)): this {
    return this.borderBottom(color);
  }
}
