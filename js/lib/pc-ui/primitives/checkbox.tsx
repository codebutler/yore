// Checkbox — native <input type=checkbox>. Returns an inert ElementSpec (see
// ./spec.ts for the sandbox invariant).
import { toggleControlStyle } from "../recipes/toggle-control.ts";
import { mergeFormStyle } from "../recipes/form-control.ts";
import type { ElementSpec, StyleObject, StandardEventProps } from "../types.ts";

export interface CheckboxProps extends Pick<StandardEventProps, "onFocus" | "onBlur"> {
  style?: StyleObject;
  class?: string;
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  disabled?: boolean;
  name?: string;
}

export function Checkbox(props: CheckboxProps = {}): ElementSpec {
  // Authored via the JSX intrinsic path, which delegates to the SAME buildSpec()
  // a direct call used — same tag ("input"), same attr allowlist (type/checked/
  // disabled/name, in that order, become attrs; everything else is style/class/
  // events), so the emitted spec is identical to the prior `buildSpec("input", p,
  // ["type", "checked", "disabled", "name"])`.
  // - `type` is always "checkbox".
  // - Bake v1's base.css toggle chrome (accent-color + margin:0), with the
  //   caller's `style` merged on top (caller wins).
  return (
    <input
      type="checkbox"
      checked={props.checked}
      disabled={props.disabled}
      name={props.name}
      style={mergeFormStyle(toggleControlStyle, props.style)}
      class={props.class}
      onChange={props.onChange}
      onFocus={props.onFocus}
      onBlur={props.onBlur}
    />
  ) as ElementSpec;
}
