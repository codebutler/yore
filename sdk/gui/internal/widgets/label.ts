// Retained Label widget (#950).

import { Widget } from "./widget.ts";
import type { Run } from "../../styled-text.ts";

/** Text in a block: a string, or runs composed like widgets —
 *  `new Label("Saved ", run("report.txt").bold(), " — ", run("3 warnings").color(Color.warning))`.
 *
 * @wren-control icon=wrench-label size=100x20 min=10x10 rows=text::multiline,textAlign:Alignment,verticalAlignment omit=KeyDown,KeyUp,Focus,Blur
 * @wren-category Common
 */
export class Label extends Widget {
  /** Makes a label from its text: strings and runs, in order. */
  constructor(...parts: readonly (string | Run)[]) {
    super("label");
    if (parts.length) this.text(parts.length === 1 ? parts[0] : parts);
  }
}
