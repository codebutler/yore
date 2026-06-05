// Input — native <input>. The browser owns IME, mobile keyboards, a11y,
// validation. `value`/`onChange`/`onInput` etc. pass straight through. Returns
// an inert ElementSpec (see ./spec.ts for the sandbox invariant).
import { formControlStyle, mergeFormStyle } from "../recipes/form-control.ts";
import { dataAriaAttrs } from "./spec.ts";
import type { ElementSpec, StyleObject, StandardEventProps } from "../types.ts";

export interface InputProps extends Pick<StandardEventProps, "onKeyDown" | "onKeyUp" | "onFocus" | "onBlur" | "controllerRef"> {
  style?: StyleObject;
  class?: string;
  type?: "text" | "password" | "email" | "url" | "tel" | "search" | "number";
  value?: string;
  onChange?: (value: string) => void;
  onInput?: (value: string) => void;
  placeholder?: string;
  autofocus?: boolean;
  readOnly?: boolean;
  disabled?: boolean;
  inputMode?: string;
  autocomplete?: string;
  spellcheck?: "true" | "false";
  autocapitalize?: string;
  name?: string;
  min?: number | string;
  max?: number | string;
  step?: number | string;
  /** `data-*` selector hooks set directly on JSX, forwarded to the element's attrs. */
  [key: `data-${string}`]: string | undefined;
  /** `aria-*` accessibility attributes set directly on JSX, forwarded to the element's attrs. */
  [key: `aria-${string}`]: string | undefined;
}

export function Input(props: InputProps = {}): ElementSpec {
  // Authored via the JSX intrinsic path: type/value/placeholder/autofocus/
  // readOnly/disabled/inputMode/autocomplete/spellcheck/autocapitalize/name/min/
  // max/step become attrs; data-*/aria- keys are spread on so the JSX rest-key
  // path forwards them into attrs; everything else is style/class/events.
  // - `type` defaults to "text".
  // - Bake v1's base.css form chrome (font/color/bg/border/padding/placeholder/
  //   focus/disabled), with the caller's `style` merged on top (caller wins).
  return (
    <input
      {...dataAriaAttrs(props)}
      type={props.type ?? "text"}
      value={props.value}
      placeholder={props.placeholder}
      autofocus={props.autofocus}
      readOnly={props.readOnly}
      disabled={props.disabled}
      inputMode={props.inputMode}
      autocomplete={props.autocomplete}
      spellcheck={props.spellcheck}
      autocapitalize={props.autocapitalize}
      name={props.name}
      min={props.min}
      max={props.max}
      step={props.step}
      style={mergeFormStyle(formControlStyle, props.style)}
      class={props.class}
      onChange={props.onChange}
      onInput={props.onInput}
      onKeyDown={props.onKeyDown}
      onKeyUp={props.onKeyUp}
      onFocus={props.onFocus}
      onBlur={props.onBlur}
      controllerRef={props.controllerRef}
    />
  );
}
