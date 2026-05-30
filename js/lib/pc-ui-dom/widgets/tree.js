// Tree — wraps <cb-tree>, the OS hierarchical-tree component used by
// File System / Outline / Sidebar trees. cb-tree's API is imperative
// (`.nodes = ...; .expanded = new Set([...]); .value = id;`); this
// widget reflects reactive `nodes` / `value` / `expanded` props onto
// the host via a ref + createEffect and turns the `tree-select` and
// `tree-toggle` custom events into standard `onSelect` / `onToggle`
// callbacks.

import { createEffect } from "solid-js";
import { h } from "../renderer.js";

/**
 * @param {{
 *   nodes?: any, value?: any, expanded?: any,
 *   onSelect?: (detail: {id: string, node: any, kind: string}) => void,
 *   onToggle?: (detail: {id: string, node: any, expanded: boolean}) => void,
 *   className?: any, hidden?: any, ref?: any,
 * }} props
 */
export function Tree(props) {
  const { nodes, value, expanded, onSelect, onToggle, className, hidden, ref } = props || {};
  return h("cb-tree", {
    class: className,
    hidden,
    ref: (el) => {
      if (onSelect) {
        el.addEventListener("tree-select", (e) => onSelect(/** @type {any} */ (e).detail));
      }
      if (onToggle) {
        el.addEventListener("tree-toggle", (e) => onToggle(/** @type {any} */ (e).detail));
      }
      // Reactive setters — mirror prop changes onto the imperative API.
      if (nodes !== undefined) {
        createEffect(() => {
          /** @type {any} */ (el).nodes = typeof nodes === "function" ? nodes() : nodes;
        });
      }
      if (value !== undefined) {
        createEffect(() => {
          const v = typeof value === "function" ? value() : value;
          if (/** @type {any} */ (el).value !== v) /** @type {any} */ (el).value = v;
        });
      }
      if (expanded !== undefined) {
        createEffect(() => {
          /** @type {any} */ (el).expanded =
            typeof expanded === "function" ? expanded() : expanded;
        });
      }
      if (typeof ref === "function") ref(el);
    },
  });
}
