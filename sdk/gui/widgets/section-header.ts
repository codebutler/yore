// Retained SectionHeader widget (#950).

import type { ThemeColor } from "../../platform/renderer/types.ts";
import { RLabel } from "./label.ts";
import { rForeground } from "./widget.ts";

export class RSectionHeader extends RLabel {
  constructor(text?: string) {
    super(text);
    this.size(12).uppercase().letterSpacing(0.06).color(rForeground(0.55));
  }

  divider(color: ThemeColor = rForeground(0.12)): this {
    return this.borderBottom(color);
  }
}
