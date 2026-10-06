// Retained Column widget (#950).

import { Widget, foregroundColor } from "./widget.ts";

/**
 * A container that lays its children out top to bottom.
 *
 * @wren-control icon=wrench-column size=120x160 min=10x10 rows=gap:Spacing,padding,justify,items:Align omit=font,foreground,tooltip,DoubleClick,KeyDown,KeyUp,Focus,Blur event=Click
 * @wren-category Layout
 * @wren-container flow column
 */
export class Column extends Widget {
  #bordered = false;

  /** Makes an empty column. */
  constructor() {
    super("column");
    this.flexCol();
  }

  /**
   * Draws a thin border around the column (or, given false, none).
   *
   * @wren-design
   */
  bordered(value = true): this {
    this.#bordered = value;
    return value ? this.border(foregroundColor(0.5), 1) : this.noBorder();
  }

  /** Whether the column has a border. */
  isBordered(): boolean {
    return this.#bordered;
  }
}
