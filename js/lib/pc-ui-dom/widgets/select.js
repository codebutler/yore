// Select — DOM-only widget. Native <select> with one <option> per
// entry. Maps to the project's <cb-select> custom element via the
// `is-cb-select` registration when adopted into a cb-window's shadow
// root (auto-registered by app-mount.js).
//
// Props:
//   value    — currently-selected option value (string|number|null)
//              or () => current value (reactive)
//   onChange — (value: string) => void
//   options  — array of { value, label } OR an array of strings
//              (string entries become {value: s, label: s})
//   disabled — boolean

import { h } from "../renderer.js";

/** @param {any} props */
export function Select(props) {
  const { value, onChange, options = [], disabled } = props;
  const normalize = (o) =>
    typeof o === "string" || typeof o === "number" ? { value: o, label: String(o) } : o;
  const items = options.map(normalize);
  return h(
    "select",
    {
      value: typeof value === "function" ? value : value,
      disabled,
      onChange: (e) => onChange?.(e.target.value),
    },
    ...items.map((o) =>
      h("option", { value: o.value == null ? "" : String(o.value) }, h("text", { text: o.label })),
    ),
  );
}
