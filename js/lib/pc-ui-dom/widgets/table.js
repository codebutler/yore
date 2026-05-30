// Table — wraps <cb-table>, the TanStack-backed data table for
// sortable / resizable / drag-reorderable / sticky-thead lists. cb-
// table's API is imperative (`.columns = ...; .data = ...; .persist
// = "key"`); this widget reflects reactive `columns` / `data` props
// onto the host via createEffect and turns the `row-click` custom
// event into a standard `onRowClick` callback.

import { createEffect } from "solid-js";
import { h } from "../renderer.js";

/**
 * @param {{
 *   columns?: any, data?: any, persist?: string,
 *   onRowClick?: (detail: {row: any, index: number}) => void,
 *   className?: any, hidden?: any, ref?: any,
 * }} props
 */
export function Table(props) {
  const { columns, data, persist, onRowClick, className, hidden, ref } = props || {};
  return h("cb-table", {
    class: className,
    hidden,
    persist,
    ref: (el) => {
      if (onRowClick) {
        el.addEventListener("row-click", (e) => onRowClick(/** @type {any} */ (e).detail));
      }
      if (columns !== undefined) {
        createEffect(() => {
          /** @type {any} */ (el).columns =
            typeof columns === "function" ? columns() : columns;
        });
      }
      if (data !== undefined) {
        createEffect(() => {
          /** @type {any} */ (el).data = typeof data === "function" ? data() : data;
        });
      }
      if (typeof ref === "function") ref(el);
    },
  });
}
