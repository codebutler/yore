import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";
import { classNameFor, styleStr } from "../style-helpers.js";
import { importCss } from "../../../css-import.js";
import { registerSheet } from "../sheets.js";

registerSheet(importCss(import.meta.url, "../../pc-ui-styles/padding.css"));

export const Padding = defineWidget((p) => {
  const all = p.all ?? 0;
  const top = p.top ?? all;
  const right = p.right ?? all;
  const bottom = p.bottom ?? all;
  const left = p.left ?? all;
  return h(
    "div",
    {
      class: () => classNameFor(p, "pcui-padding"),
      style: () => styleStr(p, `padding: ${top}px ${right}px ${bottom}px ${left}px`),
    },
    ...(p.children ?? []),
  );
});
