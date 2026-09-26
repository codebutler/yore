// Retained Box widget (#950).

import type { PaintRecipe } from "../../../platform/renderer/types.ts";
import { Widget } from "./widget.ts";

export class Box extends Widget {
  constructor(recipe: PaintRecipe = "plain") {
    super("box", recipe);
  }
}
