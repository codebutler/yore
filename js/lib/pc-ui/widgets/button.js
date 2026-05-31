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
export function Button(props, ...children) {
  // `children` are an alternative to the `label` prop — Button accepts
  // either `Button({label: "Save"})` OR `Button({onClick: ...}, Span(...))`
  // so the call site reads like the equivalent raw HTML.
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
    style: callerStyle,
    ...passthrough
  } = props;
  const reactiveVariant = typeof variant === "function";
  const reactiveActive = typeof active === "function";
  const reactiveCallerStyle = typeof callerStyle === "function";
  const baseStyle = (v, isActive, cs) => {
    const recipe = buttonRecipe({ variant: v });
    const className =
      (v ? `pcui-button pcui-button--${v}` : "pcui-button") +
      (extraClass ? " " + extraClass : "");
    const out = {
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      ...recipe,
      ...(cs || null),
      className,
    };
    if (isActive) out.state = "active";
    const colSpan = span && span > 1 ? { span } : gridCol;
    if (colSpan) out.gridColumn = colSpan;
    if (gridRow) out.gridRow = gridRow;
    return out;
  };
  const style =
    reactiveVariant || reactiveActive || reactiveCallerStyle
      ? () =>
          baseStyle(
            reactiveVariant ? variant() : variant,
            reactiveActive ? active() : active,
            reactiveCallerStyle ? callerStyle() : callerStyle,
          )
      : baseStyle(variant, active, callerStyle);
  // `label` may be a string, a node from Span()/etc., OR a function
  // for reactive labels. Wrap strings/numbers/functions in Text so the
  // renderer's text prop handles them; pass anything node-shaped through
  // verbatim so an icon-span doesn't get stringified to "[object Object]".
  // If varargs `children` are supplied, they win over `label` entirely.
  const isPrimitive =
    label == null || typeof label === "string" || typeof label === "number" || typeof label === "function";
  const explicitContent = icon
    ? [Icon({ name: icon })]
    : children.length
      ? children
      : isPrimitive
        ? [Text(null, label)]
        : [label];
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
    ...explicitContent,
  );
}
