// Retained Notice widget (#950).

import { Box } from "./box.ts";
import { accentColor, dangerColor } from "./widget.ts";

export class Notice extends Box {
  constructor(tone: "info" | "error" = "info") {
    super();
    if (tone === "error") this.borderLeft(dangerColor(), 3).bg(dangerColor(0.08));
    else this.borderLeft(accentColor(0.5), 3).bg(accentColor(0.06));
  }
}
