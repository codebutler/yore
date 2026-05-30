// Checkbox — DOM-only widget. Native <input type="checkbox"> with a
// label.
//
// Props:
//   checked  — boolean or () => boolean (reactive)
//   onChange — (next: boolean) => void
//   label    — optional text shown after the box
//   disabled — boolean
//
// Canvas backend exports a no-op stub from its barrel (the kind
// "input" doesn't render there).

import { h } from "../renderer.js";

/** @param {any} props */
export function Checkbox(props) {
  const { checked, onChange, label, disabled, name, value } = props;
  const box = h("input", {
    type: "checkbox",
    checked,
    disabled,
    name,
    value,
    onChange: (e) => onChange?.(e.target.checked),
  });
  if (!label) return box;
  return h(
    "box",
    { style: { display: "inline-flex", alignItems: "center", gap: "6px", cursor: "pointer" } },
    box,
    h("text", { text: label }),
  );
}
