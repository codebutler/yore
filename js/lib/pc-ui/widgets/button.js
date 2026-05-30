// Button — a recipe-styled Box wrapping either a Text label or an
// Icon. Both `active` and `variant` may be functions for reactive
// styling; the backend tree walker installs effects.

import { Box, Text } from "../primitives.js";
import { Icon } from "./icon.js";
import { buttonRecipe } from "../../pc-ui-recipes/button.js";

/**
 * @param {{
 *   label?: any, icon?: any, variant?: any, active?: any,
 *   onClick?: any, span?: any, gridCol?: any, gridRow?: any
 * }} props
 */
export function Button(props) {
  const { label, icon, variant, active, onClick, span, gridCol, gridRow } = props;
  // Compose the style. When `variant` or `active` is a function, we
  // wrap the whole style in a function so the backend installs a
  // single effect that re-resolves the recipe on signal change.
  const reactiveVariant = typeof variant === "function";
  const reactiveActive = typeof active === "function";
  const baseStyle = (v, isActive) => {
    const recipe = buttonRecipe({ variant: v });
    // Conventional `pcui-button pcui-button--<variant>` class names so
    // apps can target the button from their own stylesheet without
    // knowing the recipe's emotion-generated hash. Backends that
    // ignore `className` (canvas) drop it silently.
    const className = v ? `pcui-button pcui-button--${v}` : "pcui-button";
    // The button is a flex container around a single content leaf
    // (Text or Icon Image). Center it so a 16×16 icon doesn't stack
    // to the top-left of a 47×20 cell. Recipe wins if it sets its own.
    const out = {
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      ...recipe,
      onClick,
      className,
    };
    if (isActive) out.state = "active";
    const colSpan = span && span > 1 ? { span } : gridCol;
    if (colSpan) out.gridColumn = colSpan;
    if (gridRow) out.gridRow = gridRow;
    return out;
  };
  const style =
    reactiveVariant || reactiveActive
      ? () => baseStyle(reactiveVariant ? variant() : variant, reactiveActive ? active() : active)
      : baseStyle(variant, active);

  // Content: Icon (resolves to Image) or Text.
  const content = icon ? Icon({ name: icon }) : Text(null, label);
  return Box(style, content);
}
