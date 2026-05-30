// Button — universal widget. Renders as a recipe-styled Box around
// either a Text label or an Icon. This is the canvas-compatible
// fallback — pc-ui-dom overrides it with a real <button> for native
// keyboard activation / focus rings / disabled / button role on the
// web. Both `active` and `variant` may be functions for reactive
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
  const reactiveVariant = typeof variant === "function";
  const reactiveActive = typeof active === "function";
  const baseStyle = (v, isActive) => {
    const recipe = buttonRecipe({ variant: v });
    const className = v ? `pcui-button pcui-button--${v}` : "pcui-button";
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
  const content = icon ? Icon({ name: icon }) : Text(null, label);
  return Box(style, content);
}
