import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";

export const Grid = defineWidget((p) =>
  h("grid", { cols: p.cols, gap: p.gap }, ...(p.children ?? [])),
);
