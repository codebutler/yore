// TextArea — native <textarea>. The browser owns IME, mobile keyboards, a11y.
// Returns an inert ElementSpec (see ./spec.ts for the sandbox invariant).
import { formControlStyle, mergeFormStyle } from "../recipes/form-control.ts";
import type { ElementSpec, StyleObject, StandardEventProps } from "../types.ts";

export interface TextAreaProps extends Pick<StandardEventProps, "onKeyDown" | "onKeyUp" | "onFocus" | "onBlur"> {
  style?: StyleObject;
  class?: string;
  value?: string;
  onChange?: (value: string) => void;
  onInput?: (value: string) => void;
  placeholder?: string;
  autofocus?: boolean;
  readOnly?: boolean;
  disabled?: boolean;
  name?: string;
  rows?: number;
  wrap?: "soft" | "hard" | "off";
}

export function TextArea(props: TextAreaProps = {}): ElementSpec {
  // Authored via the JSX intrinsic path, which delegates to the SAME buildSpec()
  // a direct call used — same tag ("textarea"), same attr allowlist (value/
  // placeholder/autofocus/readOnly/disabled/name/rows/wrap, in that order, become
  // attrs; everything else is style/class/events), so the emitted spec is
  // identical to the prior `buildSpec("textarea", p, TEXTAREA_ATTRS)`.
  // Bake v1's base.css form chrome (shared with input/select), caller `style`
  // merged on top (caller wins).
  return (
    <textarea
      value={props.value}
      placeholder={props.placeholder}
      autofocus={props.autofocus}
      readOnly={props.readOnly}
      disabled={props.disabled}
      name={props.name}
      rows={props.rows}
      wrap={props.wrap}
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
