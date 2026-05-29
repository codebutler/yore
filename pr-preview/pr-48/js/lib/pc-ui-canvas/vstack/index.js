import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";

export const VStack = defineWidget((p) =>
  h("vstack", { gap: p.gap, padding: p.padding }, ...(p.children ?? [])),
);
