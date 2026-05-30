// Radio — pc-ui widget. Produces a primitive of kind "radio"; same
// shape as Checkbox. The `name` prop groups radios together (browser
// handles mutual exclusion within a group).

import { h } from "../renderer.js";

/** @param {any} props */
export function Radio(props) {
  const { checked, onChange, label, disabled, name, value } = props;
  const radio = h("radio", {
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
