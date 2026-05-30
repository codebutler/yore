// Button — recipe-styled button widget. Renders via `h("button", …)`
// so the DOM backend gets a real <button> (Space/Enter activation,
// focus-visible rings, :disabled, native button role come for free).
// On the canvas backend `h("button")` produces a virtual node typed
// "button"; the canvas paint dispatcher can treat that as a box with
// a click region — until canvas is unparked it just won't render,
// which is consistent with everything else on that backend right now.
//
// Both `active` and `variant` may be functions for reactive styling;
// the backend tree walker installs effects.

import { h } from "pc-ui";
import { Text } from "../primitives.js";
import { Icon } from "./icon.js";
import { buttonRecipe } from "../../pc-ui-recipes/button.js";

/**
 * @param {{
 *   label?: any, icon?: any, variant?: any, active?: any,
 *   onClick?: any, disabled?: any, title?: any, ariaLabel?: any,
 *   span?: any, gridCol?: any, gridRow?: any,
 *   className?: any, ref?: any, [k: string]: any,
 * }} props
 */
export function Button(props) {
  const {
    label,
    icon,
    variant,
    active,
    onClick,
    disabled,
    title,
    ariaLabel,
    span,
    gridCol,
    gridRow,
    className: extraClass,
    ref,
    ...passthrough
  } = props;
  const reactiveVariant = typeof variant === "function";
  const reactiveActive = typeof active === "function";
  const baseStyle = (v, isActive) => {
    const recipe = buttonRecipe({ variant: v });
    const className =
      (v ? `pcui-button pcui-button--${v}` : "pcui-button") +
      (extraClass ? " " + extraClass : "");
    const out = {
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      ...recipe,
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
  return h(
    "button",
    {
      type: "button",
      style,
      onClick,
      disabled,
      title,
      "aria-label": ariaLabel,
      ref,
      ...passthrough,
    },
    content,
  );
}
