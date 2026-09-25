// Text inline in a line of other widgets: the base of Span, Bold and
// InlineCode (#950).

import { Widget } from "./widget.ts";
import type { Run } from "../../styled-text.ts";

export class InlineText extends Widget {
  constructor(...parts: readonly (string | Run)[]) {
    super("text-run");
    if (parts.length) this.text(parts.length === 1 ? parts[0] : parts);
  }
}
