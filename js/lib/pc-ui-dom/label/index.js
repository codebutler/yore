// Label — DOM impl. Resolves the label recipe + variant prop to a
// style object, hands it to the per-window emotion css() for a class
// name.

import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";
import { labelRecipe } from "../../pc-ui-recipes/label.js";
import { activeCss } from "../active-emotion.js";
import { layoutStyleString } from "../layout-props.js";

export const Label = defineWidget((p) => {
  const css = activeCss.current;
  if (!css) throw new Error("Label: no active emotion css — call inside defineApp's component");

  return h(
    "span",
    {
      class: () => {
        const variant = typeof p.variant === "function" ? p.variant() : p.variant;
        // Recipe class (emotion-generated) + the conventional
        // `pcui-label pcui-label--<variant>` classes so app-supplied
        // CSS variants (e.g. clock-pcui's --clock-time / --cal-cell)
        // still match. The `&.is-other` / `&.is-today` extra classes
        // come through the `className` prop below.
        const recipeCls = css(labelRecipe({ variant }));
        const variantCls = variant ? `pcui-label pcui-label--${variant}` : "pcui-label";
        const extra = typeof p.className === "function" ? p.className() : p.className;
        return extra ? `${recipeCls} ${variantCls} ${extra}` : `${recipeCls} ${variantCls}`;
      },
      style: () => layoutStyleString(p),
    },
    p.text,
  );
});
