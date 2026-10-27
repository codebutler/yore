// Retained StatusBar widget (#950).

import { Widget } from "./widget.ts";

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
 * @wren-control icon=dock size=240x22 min=40x16 event=Click
 * @wren-category Bars
 * @wren-container flow row own
 */
export class StatusBar extends Widget {
  /** Makes an empty status bar. */
  constructor() {
    super("box", "status-bar");
    this.flexRow();
  }
}
