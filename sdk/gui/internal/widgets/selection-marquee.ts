// Retained rubber-band selection marquee shared by desktop and icon grids.

import { accentColor, Widget } from "./widget.ts";

export class SelectionMarquee extends Widget {
  constructor() {
    super("selection-marquee");
    this.absolute()
      .z(1)
      .noPointer()
      .border(accentColor(0.7), 1, "dashed")
      .paintBackground(accentColor(0.12));
  }

  frame(left: number, top: number, width: number, height: number): this {
    return this.left(left).top(top).w(width).h(height);
  }
}
