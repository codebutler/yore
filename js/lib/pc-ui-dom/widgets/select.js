// Select — DOM widget wrapping <cb-select>, the project's
// openMenu-styled dropdown. cb-select dispatches `change` with
// detail.value when a new option is picked; the widget wires that to
// onChange and exposes the standard prop shape.
//
// Two ways to populate options:
//   1. `options: [{ value, label, style? }, ...]` (imperative API on
//       cb-select, but the widget handles the .options = ... write
//       via a ref so callers don't have to).
//   2. Children — pass <option value="..."> nodes; cb-select reads them
//       from the light DOM on connect.
//
// Props:
//   value     — currently-selected value, or () => value (reactive)
//   onChange  — (value: string) => void
//   options   — array of { value, label, style? } OR array of strings
//   disabled  — boolean
//   className — extra classes on cb-select
//   ref       — (el) => void; the cb-select host

import { createEffect } from "solid-js";
import { h } from "../renderer.js";

/** @param {any} props */
export function Select(props) {
  const { value, onChange, options, disabled, className, ariaLabel, name, ref } = props;
  const initialValue = typeof value === "function" ? value() : value;
  const reactiveValue = typeof value === "function";
  const normalize = (o) =>
    typeof o === "string" || typeof o === "number" ? { value: o, label: String(o) } : o;
  /** @type {any[] | undefined} */
  const items = options ? options.map(normalize) : undefined;

  return h("cb-select", {
    class: className,
    "aria-label": ariaLabel,
    name,
    disabled,
    ref: (el) => {
      // cb-select takes options via direct .options assignment, not
      // setAttribute; same for .value.
      if (items) /** @type {any} */ (el).options = items;
      if (initialValue != null) /** @type {any} */ (el).value = initialValue;
      el.addEventListener("change", (e) => {
        onChange?.(/** @type {any} */ (e).detail.value);
      });
      if (reactiveValue) {
        // Re-apply when the reactive value changes externally. h()
        // doesn't auto-wrap functions in `value` for non-IDL custom
        // elements, so do it ourselves.
        createEffect(() => {
          const next = /** @type {() => any} */ (value)();
          if (/** @type {any} */ (el).value !== next) {
            /** @type {any} */ (el).value = next;
          }
        });
      }
      if (typeof ref === "function") ref(el);
    },
  });
}
