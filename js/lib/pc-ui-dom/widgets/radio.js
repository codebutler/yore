// Radio — DOM-only widget. Native <input type="radio">. Same shape as
// Checkbox; the `name` prop groups radios together (browser handles
// mutual exclusion within a group).

import { h } from "../renderer.js";

/** @param {any} props */
export function Radio(props) {
  const { checked, onChange, label, disabled, name, value } = props;
  const radio = h("input", {
    type: "radio",
    checked,
    disabled,
    name,
    value,
    onChange: (e) => onChange?.(e.target.checked),
  });
  if (!label) return radio;
  return h(
    "box",
    { style: { display: "inline-flex", alignItems: "center", gap: "6px", cursor: "pointer" } },
    radio,
    h("text", { text: label }),
  );
}
