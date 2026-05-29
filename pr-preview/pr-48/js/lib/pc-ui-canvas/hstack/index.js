import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";

export const HStack = defineWidget((p) =>
  h("hstack", { gap: p.gap, padding: p.padding }, ...(p.children ?? [])),
);
