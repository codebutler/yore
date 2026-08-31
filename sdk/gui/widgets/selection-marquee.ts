// Retained rubber-band selection marquee shared by desktop and icon grids.

import { rAccent, RWidget } from "./widget.ts";

export class RSelectionMarquee extends RWidget {
  constructor() {
    super("selection-marquee");
    this.absolute().z(1).noPointer().border(rAccent(0.7), 1, "dashed").bg(rAccent(0.12));
  }

  frame(left: number, top: number, width: number, height: number): this {
    return this.left(left).top(top).w(width).h(height);
  }
}
