import { createEffect } from "../../../../vendor/solid/solid.mjs";
import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";
import { classNameFor, styleStr } from "../style-helpers.js";
import { importCss } from "../../../css-import.js";
import { registerSheet } from "../sheets.js";

registerSheet(importCss(import.meta.url, "./style.css"));

export const Canvas = defineWidget((p) =>
  h("canvas", {
    class: () => classNameFor(p, "pcui-canvas"),
    style: () => styleStr(p),
    width: p.width,
    height: p.height,
    ref: (el) => {
      // Reactive draw — re-runs whenever any signal `draw` reads changes.
      createEffect(() => {
        if (el && p.draw) p.draw(el.getContext("2d"));
      });
    },
  }),
);
