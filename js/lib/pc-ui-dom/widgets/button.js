// Button — DOM-specific override that renders a real <button>
// element, so Space/Enter activation, focus-visible rings, the
// :disabled pseudo, and the native button role come for free. Same
// API as the universal Button in pc-ui/widgets/button.js (which
// pc-ui-canvas re-exports as the canvas-compatible fallback).

import { h } from "../renderer.js";
import { Text } from "../../pc-ui/primitives.js";
import { Icon } from "../../pc-ui/widgets/icon.js";
import { buttonRecipe } from "../../pc-ui-recipes/button.js";

/**
 * @param {{
 *   label?: any, icon?: any, variant?: any, active?: any,
 *   onClick?: any, disabled?: any, title?: any, ariaLabel?: any,
 *   span?: any, gridCol?: any, gridRow?: any,
 *   className?: any, ref?: any,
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
    },
    content,
  );
}
