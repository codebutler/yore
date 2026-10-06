// Retained Grid widget (#950).

import { Widget } from "./widget.ts";

/**
 * A grid of `columns` equal columns; its children fill it row by row.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Grid, Label
 * var g = Grid.new(2).gap(4).child(Label.new("a")).child(Label.new("b"))
 * ```
 *
 * @wren-control icon=icons size=200x120 min=40x30 event=Click
 * @wren-category Layout
 * @wren-container
 */
export class Grid extends Widget {
  /** Makes a grid of `columns` columns. */
  constructor(columns = 1) {
    super("grid");
    this.layout({ mode: "grid", columns });
  }
}
