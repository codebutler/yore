// Retained Box widget (#950).

import type { PaintRecipe } from "../../../platform/renderer/types.ts";
import { Widget } from "./widget.ts";

/**
 * A plain container for other widgets.
 *
 * @wren-control icon=square size=120x80 min=10x10 event=Click
 * @wren-category Layout
 * @wren-container
 */
export class Box extends Widget {
  /** Makes an empty box. */
  constructor(recipe: PaintRecipe = "plain") {
    super("box", recipe);
  }
}
