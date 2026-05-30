// Checkbox — pc-ui widget. Produces a primitive of kind "checkbox";
// the DOM backend renders it as <input type="checkbox">, the canvas
// backend ignores it (stub from pc-ui-canvas's barrel).
//
// Props:
//   checked  — boolean or () => boolean (reactive)
//   onChange — (next: boolean) => void
//   label    — optional text shown after the box
//   disabled — boolean
//   name     — form-group name
//   value    — form-group value

import { h } from "../renderer.js";

/** @param {any} props */
export function Checkbox(props) {
  const { checked, onChange, label, disabled, name, value } = props;
  const box = h("checkbox", {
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
