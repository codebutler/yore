// TextField — pc-ui widget. Produces a primitive of kind "text-field";
// the DOM backend renders it as <input>. Default type is "text"; pass
// `type: "search" | "password" | "email" | "tel" | "url" | "number"`
// for the other single-line input variants.
//
// Props:
//   value       — string or () => string (reactive)
//   onInput     — (value: string) => void; fires on every keystroke
//   onChange    — (value: string) => void; fires on commit (blur/Enter)
//   onKeyDown   — (e: KeyboardEvent) => void
//   placeholder — string
//   maxLength   — number
//   min / max / step — for type="number" (and other numeric variants)
//   disabled    — boolean (reactive ok)
//   readOnly    — boolean (reactive ok)
//   className   — extra class names
//   autoFocus   — boolean; focuses the input after mount
//   ref         — (el: HTMLInputElement) => void; captures the underlying
//                 element so the caller can focus(), select(), or read .value
//   type        — input type (default "text")
//   autocomplete, spellcheck — passed through as HTML attrs
//   onFocus / onBlur — extra event handlers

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
    min,
    max,
    step,
    disabled,
    readOnly,
    className,
    autoFocus,
    ariaLabel,
    name,
    ref,
    type,
    autocomplete,
    spellcheck,
    onFocus,
    onBlur,
  } = props;
  return h("text-field", {
    value,
    disabled,
    readOnly,
    placeholder,
    maxLength,
    min,
    max,
    step,
    name,
    type: type || "text",
    autocomplete,
    spellcheck,
    class: className,
    "aria-label": ariaLabel,
    onInput: (e) => onInput?.(e.target.value),
    onChange: (e) => onChange?.(e.target.value),
    onKeyDown: (e) => onKeyDown?.(e),
    onFocus,
    onBlur,
    ref: (el) => {
      if (autoFocus) queueMicrotask(() => el.focus());
      if (typeof ref === "function") ref(el);
    },
  });
}
