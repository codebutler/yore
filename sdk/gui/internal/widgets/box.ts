// Retained Box widget: the one container, with a flow (toolkit consolidation
// PR 3; it replaced Row, Column and Grid).

import type { PaintRecipe } from "../../../platform/renderer/types.ts";
import { parseFrTracks } from "../grid-tracks.ts";
import type { Color } from "../../../std/color.ts";
import { Widget, foregroundColor } from "./widget.ts";

/** Which edges a bordered box draws its border along. */
export type BoxBorderEdges =
  | "all"
  | "top"
  | "bottom"
  | "left"
  | "right"
  | "top-bottom"
  | "left-right";

/** How a box lays its children out. */
export type BoxFlow = "free" | "row" | "column" | "grid";

/** Which ways a box scrolls content that does not fit. */
export type BoxScrolling = "both" | "horizontal" | "vertical" | "none";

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
 * @wren-control icon=square size=120x80 min=10x10 rows=flow:Flow,gridColumns:Columns,gridRowSizes:Row_Sizes,gap:Spacing,padding,padTSafeArea:Top_Safe_Area_Padding,padBSafeArea:Bottom_Safe_Area_Padding,rounded:Corner_Radius,justify,items:Align,wrapping:Wrap,bordered,borderColor:Border_Color,borderEdges:Border_Edges,scrolling:Scrolling,opacity:Opacity omit=font,tooltip,DoubleClick,KeyDown,KeyUp,Focus,Blur event=Click order=170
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
  #borderColor: Color | null = null;
  #borderEdges: BoxBorderEdges = "all";
  #scrolling: BoxScrolling = "none";
  #wrapping = false;
  #borderDrawn = false;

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
   * Scrolls the box's content when it does not fit: up and down
   * ("vertical"), sideways ("horizontal"), both ways ("both"), or not at all
   * ("none", the default: the content spills out).
   *
   * @wren-design
   * @wren-default none
   * @example
   * ```wren
   * import "gui/toolkit" for Box
   * var pane = Box.new().scrolling("vertical")
   * System.print(pane.getScrolling()) //> vertical
   * ```
   */
  scrolling(value: BoxScrolling): this {
    const before = this.#scrolling;
    this.#scrolling = value;
    const scrolls = (v: BoxScrolling, axis: "x" | "y") =>
      v === "both" || v === (axis === "x" ? "horizontal" : "vertical");
    // Only an axis whose scrolling changes is written, so a clip set on the
    // box (a form's container clips what is placed in it) stays on the
    // other axis.
    const changes: { overflowX?: "auto" | undefined; overflowY?: "auto" | undefined } = {};
    if (scrolls(value, "x") !== scrolls(before, "x"))
      changes.overflowX = scrolls(value, "x") ? "auto" : undefined;
    if (scrolls(value, "y") !== scrolls(before, "y"))
      changes.overflowY = scrolls(value, "y") ? "auto" : undefined;
    return Object.keys(changes).length ? this.layout(changes) : this;
  }

  /** Which ways the box scrolls content that does not fit. */
  getScrolling(): BoxScrolling {
    return this.#scrolling;
  }

  /**
   * Lets a row or column box move the children that do not fit onto another
   * line (or, given false, keeps them on one). A form row that wraps keeps
   * its fields on a narrow screen instead of running past the edge.
   *
   * @wren-design
   * @wren-default false
   */
  wrapping(value = true): this {
    this.#wrapping = value;
    return this.flexWrap(value ? "wrap" : null);
  }

  /** Whether the box moves children that do not fit onto another line. */
  isWrapping(): boolean {
    return this.#wrapping;
  }

  /**
   * Draws a thin border around the box (or, given false, none): along the
   * edges `borderEdges` names, in `borderColor`.
   *
   * @wren-design
   */
  bordered(value = true): this {
    this.#bordered = value;
    return this.#applyBorder();
  }

  /** Whether the box has a border. */
  isBordered(): boolean {
    return this.#bordered;
  }

  /**
   * The colour of a bordered box's border (null: the foreground at half strength).
   *
   * @wren-default null
   */
  borderColor(value: Color | null): this {
    this.#borderColor = value;
    return this.#applyBorder();
  }

  /** The border's colour, or null for the foreground at half strength. */
  getBorderColor(): Color | null {
    return this.#borderColor;
  }

  /**
   * The edges a bordered box draws its border along: every one ("all"),
   * one ("top", "bottom", "left", "right"), or a pair ("top-bottom",
   * "left-right").
   *
   * @wren-default all
   */
  borderEdges(value: BoxBorderEdges): this {
    this.#borderEdges = value;
    return this.#applyBorder();
  }

  /** The edges a bordered box draws its border along. */
  getBorderEdges(): BoxBorderEdges {
    return this.#borderEdges;
  }

  /** The border the three rows call for, every edge cleared first. */
  #applyBorder(): this {
    // A box never bordered keeps no border state at all (its edges inherit nothing).
    if (!this.#bordered && !this.#borderDrawn) return this;
    this.#borderDrawn = true;
    this.noBorder().borderRight(null).borderBottom(null);
    this.paint({ borderTop: undefined, borderLeft: undefined });
    if (!this.#bordered) return this;
    const color = this.#borderColor ?? foregroundColor(0.5);
    const edges = this.#borderEdges;
    if (edges === "all") return this.border(color, 1);
    if (edges === "top" || edges === "top-bottom") this.borderTop(color);
    if (edges === "bottom" || edges === "top-bottom") this.borderBottom(color);
    if (edges === "left" || edges === "left-right") this.borderLeft(color);
    if (edges === "right" || edges === "left-right") this.borderRight(color);
    return this;
  }
}
