import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";

export const Label = defineWidget((p) =>
  h("label", { text: p.text, variant: p.variant }),
);
