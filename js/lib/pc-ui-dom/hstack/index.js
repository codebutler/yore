import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";
import { classNameFor, styleStr } from "../style-helpers.js";
import { importCss } from "../../../css-import.js";
import { registerSheet } from "../sheets.js";
import { layoutStyleString } from "../layout-props.js";

registerSheet(importCss(import.meta.url, "../../pc-ui-styles/hstack.css"));

export const HStack = defineWidget((p) =>
  h(
    "div",
    {
      class: () => classNameFor(p, "pcui-hstack"),
      style: () =>
        styleStr(
          p,
          [`gap: ${p.gap ?? 0}px`, `padding: ${p.padding ?? 0}px`, layoutStyleString(p)]
            .filter(Boolean)
            .join("; "),
        ),
    },
    ...(p.children ?? []),
  ),
);
