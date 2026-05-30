// Empty — wraps <cb-empty>. The OS placeholder for "nothing here yet"
// states (mail folders, glyph search results, settings lists). Pass
// `text` as a string OR a function for reactive content. `overlay`
// renders as `data-overlay`, positioning absolutely inside a relative
// parent — for when the list itself is `position: relative` and the
// placeholder should center across it.

import { h } from "../renderer.js";

/**
 * @param {{
 *   text?: any, overlay?: boolean, hidden?: any,
 *   className?: any, ref?: any,
 * }} props
 */
export function Empty(props, ...children) {
  const { text, overlay, hidden, className, ref } = props || {};
  return h(
    "cb-empty",
    {
      class: className,
      hidden,
      "data-overlay": overlay ? "1" : undefined,
      text,
      ref,
    },
    ...children,
  );
}
