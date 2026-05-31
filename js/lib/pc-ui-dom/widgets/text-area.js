// TextArea — pc-ui widget. Produces a primitive of kind "text-area";
// the DOM backend renders it as <textarea>.
//
// Props:
//   value       — string or () => string (reactive)
//   onInput     — (value: string) => void; fires on every keystroke
//   onChange    — (value: string) => void; fires on commit (blur)
//   onKeyDown   — (e: KeyboardEvent) => void
//   placeholder — string
//   maxLength   — number
//   rows / cols — number
//   disabled    — boolean (reactive ok)
//   readOnly    — boolean (reactive ok)
//   className   — extra class names
//   autoFocus   — boolean; focuses the textarea after mount
//   ref         — (el: HTMLTextAreaElement) => void
//   wrap        — "hard" | "soft" | "off" (default browser default)
//   spellcheck  — boolean
//   onFocus / onBlur — extra event handlers (passed through to <textarea>)

import { h } from "../renderer.js";

/** @param {any} props */
export function TextArea(props) {
  const {
    value,
    onInput,
    onChange,
    onKeyDown,
    placeholder,
    maxLength,
    rows,
    cols,
    disabled,
    readOnly,
    className,
    autoFocus,
    ariaLabel,
    name,
    ref,
    wrap,
    spellcheck,
    onFocus,
    onBlur,
    style,
  } = props;
  return h("text-area", {
    value,
    disabled,
    readOnly,
    placeholder,
    maxLength,
    rows,
    cols,
    wrap,
    name,
    spellcheck,
    class: className,
    style,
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
