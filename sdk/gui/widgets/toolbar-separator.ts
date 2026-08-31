// Retained ToolbarSeparator widget (#950).

import { RBox } from "./box.ts";
import { rForeground } from "./widget.ts";

export class RToolbarSeparator extends RBox {
  constructor() {
    super();
    this.flexNone().w(1).h(20).bg(rForeground(0.2));
  }
}
