// Toolbar — pc-ui widget wrapping <cb-toolbar>. The matching
// ToolButton / MenuButton widgets wrap <cb-tool-button> and
// <cb-menu-button>. cb-toolbar fires a `toolbar-action` event with
// detail.act when one of its <cb-tool-button act="..."> children is
// clicked; Toolbar exposes that as an `onAction(act)` prop.

import { h } from "../renderer.js";

/** @param {any} props */
export function Toolbar(props, ...children) {
  const { onAction, className, hidden, ref } = props || {};
  return h(
    "cb-toolbar",
    {
      class: className,
      hidden,
      ref: (el) => {
        if (onAction) {
          el.addEventListener("toolbar-action", (e) => {
            onAction(/** @type {any} */ (e).detail.act);
          });
        }
        if (typeof ref === "function") ref(el);
      },
    },
    ...children,
  );
}

/** @param {any} props */
export function ToolButton(props, ...children) {
  const { act, title, disabled, className, ref } = props || {};
  return h(
    "cb-tool-button",
    { act, title, disabled, class: className, ref },
    ...children,
  );
}

/** @param {any} props */
export function MenuButton(props, ...children) {
  const { title, disabled, className, onClick, ref } = props || {};
  return h(
    "cb-menu-button",
    { title, disabled, class: className, onClick, ref },
    ...children,
  );
}
