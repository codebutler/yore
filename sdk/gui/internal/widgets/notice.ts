// Retained Notice widget (#950).

import { Box } from "./box.ts";
import { accentColor, dangerColor } from "./widget.ts";

/**
 * An inline banner with a tinted left rule: an info note, or an error.
 *
 * @example
 * ```wren
 * import "gui/status" for Notice
 * import "gui/toolkit" for Label
 * var warning = Notice.new("error").p(8).child(Label.new("Could not save."))
 * ```
 *
 * @wren-control icon=info-box size=200x40 min=40x20 event=Click
 * @wren-category Status
 * @wren-container
 */
export class Notice extends Box {
  /** Makes a banner in the "info" (accent) or "error" (danger) tone. */
  constructor(tone: "info" | "error" = "info") {
    super();
    if (tone === "error") this.borderLeft(dangerColor(), 3).paintBackground(dangerColor(0.08));
    else this.borderLeft(accentColor(0.5), 3).paintBackground(accentColor(0.06));
  }
}
