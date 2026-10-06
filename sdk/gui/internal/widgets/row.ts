// Retained Row widget (#950).

import { Widget, foregroundColor } from "./widget.ts";

/**
 * A container that lays its children out left to right.
 *
 * @wren-control icon=wrench-row size=240x40 min=10x10 rows=gap:Spacing,padding,justify,items:Align omit=font,foreground,tooltip,DoubleClick,KeyDown,KeyUp,Focus,Blur event=Click
 * @wren-category Layout
 * @wren-container flow row
 */
export class Row extends Widget {
  #bordered = false;

  /** Makes an empty row. */
  constructor() {
    super("row");
    this.flexRow();
  }

  /**
   * Draws a thin border around the row (or, given false, none).
   *
   * @wren-design
   */
  bordered(value = true): this {
    this.#bordered = value;
    return value ? this.border(foregroundColor(0.5), 1) : this.noBorder();
  }

  /** Whether the row has a border. */
  isBordered(): boolean {
    return this.#bordered;
  }
}
