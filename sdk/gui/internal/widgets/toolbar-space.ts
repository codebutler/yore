// toolbar-space.ts — a toolbar arrangement's "space": a fixed gap between
// buttons. It is a separator that draws nothing, so the toolbar's overflow
// treats it like one (it moves into » as a menu rule, never dangling) rather
// than as a Spacer's flexible room, which overflow skips and pins after.

import { ToolbarSeparator } from "./toolbar-separator.ts";
import { transparentColor } from "./widget.ts";

/** The width of a toolbar's fixed gap. */
const SPACE_PX = 12;

/** A fixed gap in a window's toolbar. */
export class ToolbarSpace extends ToolbarSeparator {
  constructor() {
    super();
    this.w(SPACE_PX).paintBackground(transparentColor());
  }
}
