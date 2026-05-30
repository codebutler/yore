// ShareStatus — wraps <cb-share-status>, the small statusbar chip
// document apps show when their file has a live collab session. The
// component exposes imperative `.set(state)` / `.clear()` methods;
// apps drive it via a ref (no reactive props today).

import { h } from "../renderer.js";

/** @param {{ className?: any, hidden?: any, ref?: any }} props */
export function ShareStatus(props) {
  const { className, hidden, ref } = props || {};
  return h("cb-share-status", { class: className, hidden, ref });
}
