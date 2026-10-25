// Retained StatusBar widget (#950).

import { Box, type BoxFlow } from "./box.ts";

/**
 * The strip along the bottom of a window: status text, counts, small
 * toggles. Every window footer is one.
 *
 * @example
 * ```wren
 * import "gui/bars" for StatusBar
 * import "gui/toolkit" for Text
 * var bar = StatusBar.new().child(Text.new("Ready"))
 * ```
 *
 * @wren-control icon=dock size=240x22 min=40x16 omit=flow,gridColumns event=Click
 * @wren-category Bars
 * @wren-container flow row own
 */
export class StatusBar extends Box {
  /** Makes an empty status bar. */
  constructor() {
    super("status-bar");
    super.flow("row");
  }

  /** A status bar always arranges its children from left to right. A Wrench
   *  form re-applies a control's stored props, Flow's "free" default
   *  included, and a free box is a block: the bar's items stacked out of
   *  sight below it (Porthole's Panels button). */
  override flow(_value: BoxFlow): this {
    return super.flow("row");
  }
}
