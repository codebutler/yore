// Retained Box widget: the one container, with a flow (toolkit consolidation
// PR 3; it replaced Row, Column and Grid).

import type { PaintRecipe } from "../../../platform/renderer/types.ts";
import { parseFrTracks } from "../grid-tracks.ts";
import { Widget, foregroundColor } from "./widget.ts";

/** How a box lays its children out. */
export type BoxFlow = "free" | "row" | "column" | "grid";

/**
 * A container for other widgets. Its `flow` lays them out: `free` (the
 * default — they sit where they are placed, as blocks), `row` (left to
 * right), `column` (top to bottom) or `grid` (`gridColumns` equal columns, filled
 * row by row).
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Box, Text
 * var g = Box.new().flow("grid").gridColumns(2).gap(4).child(Text.new("a")).child(Text.new("b"))
 * System.print(g.flow) //> grid
 * ```
 *
 * @example
 * ```ts
 * import { Box, Button } from "../../sdk/gui/toolkit.ts";
 * const bar = new Box().flow("row").gap(6).children([new Button("OK"), new Button("Cancel")]);
 * const keypad = new Box().flow("grid").gridColumns(4).gap(4);
 * ```
 *
 * @wren-control icon=square size=120x80 min=10x10 rows=flow:Flow,gridColumns:Columns,gridRowSizes:Row_Sizes,gap:Spacing,padding,padX:Horizontal_Padding,padY:Vertical_Padding,rounded:Corner_Radius,justify,items:Align,bordered,opacity:Opacity omit=font,tooltip,DoubleClick,KeyDown,KeyUp,Focus,Blur event=Click order=170
 * @wren-category Layout
 * @wren-container flow=flow columns=gridColumns rowSizes=gridRowSizes
 * @wren-role container
 * @wren-design-outline isBordered
 */
export class Box extends Widget {
  #flow: BoxFlow = "free";
  #columns = 1;
  #rowSizes = "";
  /** Whether Row Sizes was ever given: until then the row tracks are not this box's to rewrite. */
  #rowSizesGiven = false;
  #bordered = false;

  /** Makes an empty box. */
  constructor(recipe: PaintRecipe = "plain") {
    super("box", recipe);
  }

  /**
   * Sets how the children are laid out: "free", "row", "column" or "grid".
   *
   * @wren-design
   * @wren-default free
   */
  flow(value: BoxFlow): this {
    this.#flow = value;
    switch (value) {
      case "row":
        this.flexRow();
        break;
      case "column":
        this.flexCol();
        break;
      case "grid":
        this.gridCols(this.#columns);
        break;
      default:
        this.block();
    }
    return this.#rowSizesGiven ? this.#applyRowSizes() : this;
  }

  /** How the children are laid out. */
  getFlow(): BoxFlow {
    return this.#flow;
  }

  /**
   * The number of equal columns a grid box has (1 by default).
   *
   * @wren-design min=1
   * @wren-default 1
   */
  gridColumns(value: number): this {
    this.#columns = Math.max(1, Math.floor(value));
    return this.#flow === "grid" ? this.gridCols(this.#columns) : this;
  }

  /**
   * The heights of a grid box's rows, as relative shares: "1 1 2" is three
   * rows, the last twice as tall. Empty (the default) sizes the rows by their
   * content. A grid's rows only; kept, and unused, while the flow is
   * something else.
   *
   * @wren-design format=tracks
   * @wren-default ""
   */
  gridRowSizes(value: string): this {
    const tracks = parseFrTracks(value);
    this.#rowSizes = tracks.length ? value.trim().split(/\s+/).join(" ") : "";
    this.#rowSizesGiven = true;
    return this.#applyRowSizes();
  }

  /** The rows a grid box has, as relative shares ("" for rows sized by content). */
  getGridRowSizes(): string {
    return this.#rowSizes;
  }

  /** The row tracks the flow calls for: the sizes in a grid, none anywhere else. */
  #applyRowSizes(): this {
    return this.gridRows(
      this.#flow === "grid" && this.#rowSizes ? parseFrTracks(this.#rowSizes) : [],
    );
  }

  /** The number of columns a grid box has. */
  getGridColumns(): number {
    return this.#columns;
  }

  /**
   * Draws a thin border around the box (or, given false, none).
   *
   * @wren-design
   */
  bordered(value = true): this {
    this.#bordered = value;
    return value ? this.border(foregroundColor(0.5), 1) : this.noBorder();
  }

  /** Whether the box has a border. */
  isBordered(): boolean {
    return this.#bordered;
  }
}
