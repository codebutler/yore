// Slider — pc-ui widget. Produces a primitive of kind "slider"; the
// DOM backend renders it as <input type="range">.
//
// Props:
//   value       — number or () => number (reactive)
//   onInput     — (value: number) => void; fires while dragging
//   onChange    — (value: number) => void; fires on commit (mouseup)
//   min / max / step — numeric bounds (default 0 / 100 / 1)
//   disabled    — boolean
//   className   — extra class names
//   ariaLabel   — accessibility label
//   ref         — (el: HTMLInputElement) => void

import { h } from "../renderer.js";

/** @param {any} props */
export function Slider(props) {
  const { value, onInput, onChange, min, max, step, disabled, className, ariaLabel, name, ref } =
    props;
  return h("slider", {
    value,
    disabled,
    min: min ?? 0,
    max: max ?? 100,
    step: step ?? 1,
    name,
    class: className,
    "aria-label": ariaLabel,
    onInput: (e) => onInput?.(Number(e.target.value)),
    onChange: (e) => onChange?.(Number(e.target.value)),
    ref,
  });
}
