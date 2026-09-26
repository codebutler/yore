// Retained Label widget (#950).

import { Widget } from "./widget.ts";
import type { Run } from "../../styled-text.ts";

/** Text in a block: a string, or runs composed like widgets —
 *  `new Label("Saved ", run("report.txt").bold(), " — ", run("3 warnings").color(Color.warning))`. */
export class Label extends Widget {
  /** Makes a label from its text: strings and runs, in order. */
  constructor(...parts: readonly (string | Run)[]) {
    super("label");
    if (parts.length) this.text(parts.length === 1 ? parts[0] : parts);
  }
}
