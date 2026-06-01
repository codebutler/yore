// Input — native <input>. The browser owns IME, mobile keyboards, a11y,
// validation. `value`/`onChange`/`onInput` etc. pass straight through. Returns
// an inert ElementSpec (see ./spec.ts for the sandbox invariant).
import { formControlStyle, mergeFormStyle } from "../recipes/form-control.ts";
import type { ElementSpec, StyleObject, StandardEventProps } from "../types.ts";

export interface InputProps extends Pick<StandardEventProps, "onKeyDown" | "onKeyUp" | "onFocus" | "onBlur"> {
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
  name?: string;
  min?: number | string;
  max?: number | string;
  step?: number | string;
}

export function Input(props: InputProps = {}): ElementSpec {
  // Authored via the JSX intrinsic path, which delegates to the SAME buildSpec()
  // a direct call used — same tag ("input"), same attr allowlist (type/value/
  // placeholder/autofocus/readOnly/disabled/inputMode/autocomplete/name/min/max/
  // step, in that order, become attrs; everything else is style/class/events),
  // so the emitted spec is identical to the prior `buildSpec("input", p,
  // INPUT_ATTRS)`.
  // - `type` defaults to "text" (matching the prior `p.type ??= "text"`).
  // - Bake v1's base.css form chrome (font/color/bg/border/padding/placeholder/
  //   focus/disabled), with the caller's `style` merged on top (caller wins).
  return (
    <input
      type={props.type ?? "text"}
      value={props.value}
      placeholder={props.placeholder}
      autofocus={props.autofocus}
      readOnly={props.readOnly}
      disabled={props.disabled}
      inputMode={props.inputMode}
      autocomplete={props.autocomplete}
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
    />
  ) as ElementSpec;
}
