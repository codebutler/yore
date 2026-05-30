// Label — canvas impl. A box with text content; the labelRecipe drives
// background/border/font/padding/etc. Paint reads `text` directly,
// layout reads it via the measure function the renderer installs in
// response to the prop.

import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";
import { labelRecipe } from "../../pc-ui-recipes/label.js";

export const Label = defineWidget((p) =>
  h("box", {
    style: () =>
      labelRecipe({ variant: typeof p.variant === "function" ? p.variant() : p.variant }),
    text: p.text,
  }),
);
