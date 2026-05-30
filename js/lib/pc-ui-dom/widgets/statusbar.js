// Statusbar — pc-ui widget wrapping <cb-statusbar>. Children pass
// through; the OS chrome handles the layout / border / typography.

import { h } from "../renderer.js";

/** @param {any} props */
export function Statusbar(props, ...children) {
  const { className, hidden, ref } = props || {};
  return h("cb-statusbar", { class: className, hidden, ref }, ...children);
}
