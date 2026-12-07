// Style — how a widget looks in one state (hovered, pressed, selected,
// focused), given as a value: `button.hover(new Style().background(accent(0.12)))`.
// The toolkit re-exports it (`import "gui/toolkit" for Style`); widgets keep
// what it holds, not the Style itself.

import type { PaintRefinementState, ThemeColor } from "../../platform/renderer/types.ts";
import type { Color } from "../../std/color.ts";
import { colorThemeValue } from "../../platform/renderer/color-value.ts";

const paint = (color: Color): ThemeColor => colorThemeValue(color);

let readRefinement: (style: Style) => PaintRefinementState;
let makeStyle: (refinement: PaintRefinementState) => Style;

/**
 * How a widget looks in one of its states: a background, a colour, a border,
 * an outline, a weight… Build one and give it to the state:
 * `hover(style)`, `active(style)`, `selectedStyle(style)`, `focusStyle(style)`.
 * Only what it sets changes; the rest stays the widget's own.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Button, Style
 * import "std/color" for Color
 * var go = Button.new("Go").hover(Style.new().background(Color.accent.withOpacity(0.12)).underline())
 * System.print(go.text) //> Go
 * ```
 */
export class Style {
  #value: PaintRefinementState = {};

  /** Makes an empty style: it changes nothing until you set something. */
  // The explicit documented constructor is part of the generated Wren factory surface.
  // oxlint-disable-next-line no-useless-constructor
  constructor() {}

  /** Sets the background colour. */
  background(value: Color): this {
    this.#value = { ...this.#value, background: paint(value) };
    return this;
  }

  /** Sets the text colour. */
  foreground(value: Color): this {
    this.#value = { ...this.#value, foreground: paint(value) };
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
  border(color: Color, width = 1, pattern: "solid" | "dashed" | "dotted" = "solid"): this {
    this.#value = { ...this.#value, border: { color: paint(color), width, pattern } };
    return this;
  }

  /** Sets a border along the bottom edge only. */
  borderBottom(color: Color, width = 1, pattern: "solid" | "dashed" | "dotted" = "solid"): this {
    this.#value = { ...this.#value, borderBottom: { color: paint(color), width, pattern } };
    return this;
  }

  /** Sets an outline round the border: colour, width, how far out (negative is inside), pattern. For focus, use `focusRing()`. */
  outline(
    color: Color,
    width = 2,
    offset = 0,
    pattern: "solid" | "dashed" | "dotted" = "solid",
  ): this {
    this.#value = { ...this.#value, outline: { color: paint(color), width, offset, pattern } };
    return this;
  }

  /**
   * Draws the desktop's focus ring: a dashed accent rectangle a pixel inside
   * the border ("inside", the default), round the outside of a control too
   * small to hold one ("outside"), or none, for a focus stop that shows its
   * focus another way ("none"). Every focus stop uses it, so focus looks the
   * same everywhere; give a focus state no `outline` of its own.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Box, Style
   * var card = Box.new().focusStyle(Style.new().focusRing())
   * System.print(card is Box) //> true
   * ```
   */
  focusRing(placement: "inside" | "outside" | "none" = "inside"): this {
    this.#value = { ...this.#value, focusRing: placement };
    return this;
  }

  /** Sets a drop shadow: its colour, offset, blur and spread in pixels. */
  shadow(color: Color, offsetX = 0, offsetY = 2, blur = 8, spread = 0): this {
    this.#value = {
      ...this.#value,
      shadow: { color: paint(color), offsetX, offsetY, blur, spread },
    };
    return this;
  }

  /** Underlines the text (in `color`, or the text's own). */
  underline(color?: Color): this {
    this.#value = {
      ...this.#value,
      underline: true,
      underlineColor: color ? paint(color) : undefined,
    };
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
      | "zoom-out"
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
    makeStyle = (refinement) => {
      const style = new Style();
      style.#value = refinement;
      return style;
    };
  }
}

/** A style from a paint refinement the public setters cannot spell (a
 *  mix of two colours in window chrome). Internal: not re-exported. */
export function styleOf(refinement: PaintRefinementState): Style {
  return makeStyle(refinement);
}

/** What `style` sets (the toolkit's widgets read it; a script cannot). */
export function styleRefinement(style: Style): PaintRefinementState {
  return readRefinement(style);
}
