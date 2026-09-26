// Retained ToolbarSeparator widget (#950).

import { Box } from "./box.ts";
import { foregroundColor } from "./widget.ts";

export class ToolbarSeparator extends Box {
  constructor() {
    super();
    this.flexNone().w(1).h(20).bg(foregroundColor(0.2));
  }
}
