// Retained ToolbarSeparator widget (#950).

import { Widget, foregroundColor } from "./widget.ts";

/**
 * A thin vertical rule between groups of toolbar buttons. In an overflowed
 * toolbar it becomes a menu separator.
 *
 * @wren-control icon=minus size=1x20 min=1x8
 * @wren-category Bars
 */
export class ToolbarSeparator extends Widget {
  /** Makes a separator. */
  constructor() {
    super("box");
    this.flexNone().w(1).h(20).paintBackground(foregroundColor(0.2));
  }
}
