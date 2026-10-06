// Retained StatusBar widget (#950).

import { Box } from "./box.ts";

/**
 * The strip along the bottom of a window: status text, counts, small
 * toggles. Every window footer is one.
 *
 * @example
 * ```wren
 * import "gui/bars" for StatusBar
 * import "gui/toolkit" for Label
 * var bar = StatusBar.new().child(Label.new("Ready"))
 * ```
 *
 * @wren-control icon=dock size=240x22 min=40x16 event=Click
 * @wren-category Bars
 * @wren-container flow row own
 */
export class StatusBar extends Box {
  /** Makes an empty status bar. */
  constructor() {
    super("status-bar");
  }
}
