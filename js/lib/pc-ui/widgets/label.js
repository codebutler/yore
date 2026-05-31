// Label — variant-styled text. The recipe gives layout (font,
// color, padding); the leaf is a Text primitive carrying the value.
//
// `text` may be a string OR a function for reactive labels (the
// backend installs an effect on the Text primitive's value).
//
// `onClick` is forwarded into the style object so the renderer's
// writeStyleProp attaches a click handler — this is how Label-as-
// link styling (className: "link", onClick: ...) works.
// `ref` / `hidden` / `title` ride alongside; the primitives layer's
// splitProps lifts them off the style payload onto the host element
// so callers can grab the underlying <span> (async textContent
// assignment) or toggle visibility reactively without falling back
// to a raw Container/Span.

import { Text } from "../primitives.js";
import { labelRecipe } from "../../pc-ui-recipes/label.js";

/**
 * @param {{
 *   text: any, variant?: any, className?: any, onClick?: any,
 *   ref?: any, title?: any, hidden?: any, style?: any,
 * }} props
 */
export function Label(props) {
  const { text, variant, className, onClick, ref, title, hidden, style: callerStyle } = props;
  // `variant` may be a function (reactive); if so, wrap the style in
  // a function too so the backend installs one effect for the whole
  // recipe + className resolution.
  const reactiveVariant = typeof variant === "function";
  const reactiveClassName = typeof className === "function";
  const reactiveCallerStyle = typeof callerStyle === "function";
  const baseStyle = (v, extra, cs) => {
    const recipe = labelRecipe({ variant: v });
    // Conventional `pcui-label pcui-label--<variant>` so app CSS
    // (cal-day, clock-time, etc.) can target it without knowing the
    // emotion hash. Apps add per-instance modifiers (is-today,
    // is-other-month) via the `className` prop.
    const variantCls = v ? `pcui-label pcui-label--${v}` : "pcui-label";
    const out = { ...recipe, ...(cs || null), className: extra ? `${variantCls} ${extra}` : variantCls };
    if (onClick != null) out.onClick = onClick;
    return out;
  };
  let style =
    reactiveVariant || reactiveClassName || reactiveCallerStyle
      ? () =>
          baseStyle(
            reactiveVariant ? variant() : variant,
            reactiveClassName ? className() : className,
            reactiveCallerStyle ? callerStyle() : callerStyle,
          )
      : baseStyle(variant, className, callerStyle);
  // Attribute-shaped props live alongside the style payload —
  // splitProps in the primitives layer lifts them off onto the host
  // element. For the function-valued (reactive) style case we can't
  // attach to an object, so wrap with a second object that style:
  // points to the thunk.
  if (typeof style === "function" || ref != null || hidden != null || title != null) {
    const wrapped = { style };
    if (ref != null) wrapped.ref = ref;
    if (hidden != null) wrapped.hidden = hidden;
    if (title != null) wrapped.title = title;
    return Text(wrapped, text);
  }
  return Text(style, text);
}
