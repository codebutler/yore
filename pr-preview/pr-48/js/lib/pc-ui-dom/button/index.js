// Button — DOM impl. The library button recipe resolves to a style
// object; per-window emotion css() turns that into a class name. The
// `is-active` class (toggled from the `active` prop) drives the
// recipe's `&.is-active` selector branch via the cascade.

import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";
import { buttonRecipe } from "../../pc-ui-recipes/button.js";
import { resolveIconClass } from "../../pc-ui-recipes/icon.js";
import { activeCss } from "../active-emotion.js";
import { layoutStyleString } from "../layout-props.js";

export const Button = defineWidget((p) => {
  const css = activeCss.current; // captured per-window at construction time
  if (!css) throw new Error("Button: no active emotion css — call inside defineApp's component");

  // Icon-only button: render a `<span class="px-icon px-…">` instead
  // of the text label. Matches the canvas backend's paint behavior.
  const renderContents = () => {
    const icon = typeof p.icon === "function" ? p.icon() : p.icon;
    if (icon) {
      const iconCls = resolveIconClass(icon) || "";
      return h("span", { class: `px-icon ${iconCls}`.trim() });
    }
    return p.label;
  };

  return h(
    "button",
    {
      class: () => {
        const variant = typeof p.variant === "function" ? p.variant() : p.variant;
        const active = typeof p.active === "function" ? p.active() : p.active;
        // Recipe class (emotion-generated) + the conventional
        // `pcui-button pcui-button--<variant>` classes so app-supplied
        // CSS variants (e.g. clock-pcui's --nav) still match.
        const recipeCls = css(buttonRecipe({ variant }));
        const variantCls = variant ? `pcui-button pcui-button--${variant}` : "pcui-button";
        return active ? `${recipeCls} ${variantCls} is-active` : `${recipeCls} ${variantCls}`;
      },
      style: () => layoutStyleString(p),
      onclick: p.onClick,
    },
    renderContents(),
  );
});
