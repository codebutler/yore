// Radio — native <input type=radio>. Returns an inert ElementSpec (see ./spec.ts
// for the sandbox invariant).
import { toggleControlStyle } from "../recipes/toggle-control.ts";
import { mergeFormStyle } from "../recipes/form-control.ts";
import type { ElementSpec, StyleObject, StandardEventProps } from "../types.ts";

export interface RadioProps extends Pick<StandardEventProps, "onFocus" | "onBlur"> {
  style?: StyleObject;
  class?: string;
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  disabled?: boolean;
  name?: string;
  value?: string;
}

export function Radio(props: RadioProps = {}): ElementSpec {
  // Authored via the JSX intrinsic path, which delegates to the SAME buildSpec()
  // a direct call used — same tag ("input"), same attr allowlist (type/checked/
  // disabled/name/value, in that order, become attrs; everything else is style/
  // class/events), so the emitted spec is identical to the prior
  // `buildSpec("input", p, ["type", "checked", "disabled", "name", "value"])`
  // with `p.type = "radio"`.
  // Bake v1's base.css toggle chrome (accent-color + margin:0), caller `style`
  // merged on top.
  return (
    <input
      type="radio"
      checked={props.checked}
      disabled={props.disabled}
      name={props.name}
      value={props.value}
      style={mergeFormStyle(toggleControlStyle, props.style)}
      class={props.class}
      onChange={props.onChange}
      onFocus={props.onFocus}
      onBlur={props.onBlur}
    />
  ) as ElementSpec;
}
