// Retained Box widget (#950).

import type { PaintRecipe } from "../../platform/renderer/types.ts";
import { RWidget } from "./widget.ts";

export class RBox extends RWidget {
  constructor(recipe: PaintRecipe = "plain") {
    super("box", recipe);
  }
}
