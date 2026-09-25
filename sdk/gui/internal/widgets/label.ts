// Retained Label widget (#950).

import { Widget } from "./widget.ts";
import type { Run } from "../../styled-text.ts";

function setParts(widget: Widget, parts: readonly (string | Run)[]): void {
  if (parts.length === 1) widget.text(parts[0]);
  else if (parts.length > 1) widget.text(parts);
}

/** Text in a block: a string, or runs composed like widgets —
 *  `new Label("Saved ", run("report.txt").bold(), " — ", run("3 warnings").color(Color.warning))`. */
export class Label extends Widget {
  constructor(...parts: readonly (string | Run)[]) {
    super("label");
    setParts(this, parts);
  }
}

/** Text inline in a line of other widgets (Span, Bold, InlineCode). */
export class InlineText extends Widget {
  constructor(...parts: readonly (string | Run)[]) {
    super("text-run");
    setParts(this, parts);
  }
}
