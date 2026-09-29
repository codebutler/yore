// Style — how a widget looks in one state (hovered, pressed, selected,
// focused), given as a value: `button.hover(new Style().bg(accent(0.12)))`.
// The toolkit re-exports it (`import "gui/toolkit" for Style`); widgets keep
// what it holds, not the Style itself.

import type { PaintRefinementState, ThemeColor } from "../../platform/renderer/types.ts";

let readRefinement: (style: Style) => PaintRefinementState;

/**
 * How a widget looks in one of its states: a background, a colour, a border,
 * an outline, a weight… Build one and give it to the state:
 * `hover(style)`, `active(style)`, `selectedStyle(style)`, `focusStyle(style)`.
 * Only what it sets changes; the rest stays the widget's own.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Button, Style
 * var go = Button.new("Go").hover(Style.new().weight("bold").underline())
 * System.print(go.text) //> Go
 * ```
 */
export class Style {
  #value: PaintRefinementState = {};

  /** Makes an empty style: it changes nothing until you set something. */
  constructor() {}

  /** Sets the background colour. */
  bg(value: ThemeColor): this {
    this.#value = { ...this.#value, background: value };
    return this;
  }

  /** Sets the text colour. */
  color(value: ThemeColor): this {
    this.#value = { ...this.#value, foreground: value };
    return this;
  }

  /** Sets how opaque the widget is, from 0 (invisible) to 1. */
  opacity(value: number): this {
    this.#value = { ...this.#value, opacity: value };
    return this;
  }

  /** Sets the text's weight: "normal", "medium", "bold", or a number (400, 700). */
  weight(value: "normal" | "medium" | "bold" | number): this {
    this.#value = { ...this.#value, weight: value };
    return this;
  }

  /** Sets a border all round: its colour, width in pixels and pattern. */
  border(color: ThemeColor, width = 1, pattern: "solid" | "dashed" | "dotted" = "solid"): this {
    this.#value = { ...this.#value, border: { color, width, pattern } };
    return this;
  }

  /** Sets a border along the bottom edge only. */
  borderBottom(
    color: ThemeColor,
    width = 1,
    pattern: "solid" | "dashed" | "dotted" = "solid",
  ): this {
    this.#value = { ...this.#value, borderBottom: { color, width, pattern } };
    return this;
  }

  /** Sets an outline outside the border (a focus ring): colour, width, how far out, pattern. */
  outline(
    color: ThemeColor,
    width = 2,
    offset = 0,
    pattern: "solid" | "dashed" | "dotted" = "solid",
  ): this {
    this.#value = { ...this.#value, outline: { color, width, offset, pattern } };
    return this;
  }

  /** Sets a drop shadow: its colour, offset, blur and spread in pixels. */
  shadow(color: ThemeColor, offsetX = 0, offsetY = 2, blur = 8, spread = 0): this {
    this.#value = { ...this.#value, shadow: { color, offsetX, offsetY, blur, spread } };
    return this;
  }

  /** Underlines the text (in `color`, or the text's own). */
  underline(color?: ThemeColor): this {
    this.#value = { ...this.#value, underline: true, underlineColor: color };
    return this;
  }

  /** Sets the pointer's shape over the widget ("pointer", "text", "move"…). */
  cursor(
    value:
      | "default"
      | "pointer"
      | "text"
      | "grab"
      | "grabbing"
      | "move"
      | "cell"
      | "copy"
      | "crosshair"
      | "not-allowed"
      | "none"
      | "zoom-in"
      | "col-resize"
      | "row-resize"
      | "ew-resize"
      | "ns-resize"
      | "nesw-resize"
      | "nwse-resize",
  ): this {
    this.#value = { ...this.#value, cursor: value };
    return this;
  }

  /** What the style sets, as the renderer's closed paint refinement. */
  private refinement(): PaintRefinementState {
    return this.#value;
  }

  static {
    readRefinement = (style) => style.refinement();
  }
}

/** What `style` sets (the toolkit's widgets read it; a script cannot). */
export function styleRefinement(style: Style): PaintRefinementState {
  return readRefinement(style);
}
