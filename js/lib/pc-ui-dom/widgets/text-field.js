// TextField — pc-ui widget. Produces a primitive of kind "text-field";
// the DOM backend renders it as <input type="text">.
//
// Props:
//   value       — string or () => string (reactive)
//   onInput     — (value: string) => void; fires on every keystroke
//   onChange    — (value: string) => void; fires on commit (blur/Enter)
//   onKeyDown   — (e: KeyboardEvent) => void
//   placeholder — string
//   maxLength   — number
//   disabled    — boolean
//   className   — extra class names
//   autoFocus   — boolean; focuses the input after mount

import { h } from "../renderer.js";

/** @param {any} props */
export function TextField(props) {
  const {
    value,
    onInput,
    onChange,
    onKeyDown,
    placeholder,
    maxLength,
    disabled,
    className,
    autoFocus,
    ariaLabel,
    name,
  } = props;
  return h("text-field", {
    value,
    disabled,
    placeholder,
    maxLength,
    name,
    class: className,
    "aria-label": ariaLabel,
    onInput: (e) => onInput?.(e.target.value),
    onChange: (e) => onChange?.(e.target.value),
    onKeyDown: (e) => onKeyDown?.(e),
    ref: autoFocus
      ? (el) => {
          queueMicrotask(() => el.focus());
        }
      : undefined,
  });
}
