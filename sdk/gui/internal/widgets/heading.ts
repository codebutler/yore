// Retained Heading widget (#950).

import { HEADING_WEIGHT, headingSize } from "../type-scale.ts";
import { Widget } from "./widget.ts";

type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

/**
 * A heading, level 1 (largest) to 6. Its level sets its size and weight from
 * the toolkit's type scale (28, 22, 18, 16, 14 and 13 pixels, bold); `size`
 * or `weight` set afterwards win.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Heading
 * var title = Heading.new(1, "Inventory")
 * System.print(title.level) //> 1
 * title.level = 3
 * System.print(title.level) //> 3
 * ```
 *
 * @example
 * ```ts
 * import { Heading } from "../../sdk/gui/toolkit.ts";
 * const title = new Heading(1, "Inventory"); // 28px, bold
 * const section = new Heading(3, "Details").size(20); // level 3, a size of its own
 * ```
 *
 * @wren-control icon=bold-solid size=160x28 min=20x14 rows=text event=Click
 * @wren-category Text
 */
export class Heading extends Widget {
  #level: HeadingLevel = 2;

  /** Makes a heading of a level (1 to 6), with its text. */
  constructor(level: HeadingLevel = 2, text?: string) {
    super("heading");
    this.semantics({ role: "heading" });
    this.#apply(level, true);
    if (text !== undefined) this.text(text);
  }

  /**
   * Sets the heading's level, 1 (largest) to 6, and with it the type scale's
   * size and weight — unless `size` or `weight` has been set to something else.
   *
   * @wren-design min=1 max=6
   * @wren-default 2
   */
  level(value: HeadingLevel): this {
    return this.#apply(value, false);
  }

  /** The heading's level, 1 to 6. */
  getLevel(): HeadingLevel {
    return this.#level;
  }

  #apply(level: HeadingLevel, first: boolean): this {
    const typography = this.state.paint.typography;
    // The scale follows the level only while the widget still wears the
    // previous level's face: a size or weight the caller chose stays.
    const scaledSize = first || typography?.size === headingSize(this.#level);
    const scaledWeight = first || typography?.weight === HEADING_WEIGHT;
    this.#level = level;
    this.content({ headingLevel: level });
    if (scaledSize) this.size(headingSize(level));
    if (scaledWeight) this.weight(HEADING_WEIGHT);
    return this;
  }
}
