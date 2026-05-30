// Label — variant-styled text. The recipe gives layout (font,
// color, padding); the leaf is a Text primitive carrying the value.
//
// `text` may be a string OR a function for reactive labels (the
// backend installs an effect on the Text primitive's value).

import { Text } from "../primitives.js";
import { labelRecipe } from "../../pc-ui-recipes/label.js";

/**
 * @param {{ text: any, variant?: any, className?: any }} props
 */
export function Label(props) {
  const { text, variant, className } = props;
  // `variant` may be a function (reactive); if so, wrap the style in
  // a function too so the backend installs one effect for the whole
  // recipe + className resolution.
  const reactiveVariant = typeof variant === "function";
  const reactiveClassName = typeof className === "function";
  const baseStyle = (v, extra) => {
    const recipe = labelRecipe({ variant: v });
    // Conventional `pcui-label pcui-label--<variant>` so app CSS
    // (cal-day, clock-time, etc.) can target it without knowing the
    // emotion hash. Apps add per-instance modifiers (is-today,
    // is-other-month) via the `className` prop.
    const variantCls = v ? `pcui-label pcui-label--${v}` : "pcui-label";
    return { ...recipe, className: extra ? `${variantCls} ${extra}` : variantCls };
  };
  const style =
    reactiveVariant || reactiveClassName
      ? () =>
          baseStyle(
            reactiveVariant ? variant() : variant,
            reactiveClassName ? className() : className,
          )
      : baseStyle(variant, className);
  return Text(style, text);
}
