// NativeSelect — native <select>. The browser owns the dropdown, keyboard nav,
// a11y. `options` is structured data (not a DOM attribute). Returns an inert
// ElementSpec (see ./spec.ts for the sandbox invariant).
import { formControlStyle, mergeFormStyle } from "../recipes/form-control.ts";
import type { ElementSpec, StyleObject, StandardEventProps, NativeSelectOption } from "../types.ts";

export interface NativeSelectProps extends Pick<StandardEventProps, "onFocus" | "onBlur"> {
  style?: StyleObject;
  class?: string;
  value?: string;
  onChange?: (value: string) => void;
  options: NativeSelectOption[];
  disabled?: boolean;
  name?: string;
}

export function NativeSelect(props: NativeSelectProps): ElementSpec {
  // Authored via the JSX intrinsic path, which delegates to the SAME buildSpec()
  // a direct call used — same tag ("select"), same attr allowlist (value/disabled/
  // name, in that order, become attrs; everything else is style/class/events), so
  // the emitted spec is identical to the prior `buildSpec("select", p, ["value",
  // "disabled", "name"])`.
  // - Bake v1's base.css form chrome (shared with input/textarea); the native
  //   <select>'s own dropdown arrow is browser-owned (chrome-only target). The
  //   caller's `style` is merged on top (caller wins).
  const spec = (
    <select
      value={props.value}
      disabled={props.disabled}
      name={props.name}
      style={mergeFormStyle(formControlStyle, props.style)}
      class={props.class}
      onChange={props.onChange}
      onFocus={props.onFocus}
      onBlur={props.onBlur}
    />
  ) as ElementSpec;
  // options is structured data, not a DOM attribute — it goes on the typed
  // `host` channel (the impl builds <option> children from it).
  spec.host = { ...spec.host, options: props.options ?? [] };
  return spec;
}
