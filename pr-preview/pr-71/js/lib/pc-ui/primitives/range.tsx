// Range — native <input type=range>. Returns an inert ElementSpec (see ./spec.ts
// for the sandbox invariant).
import { rangeStyle } from "../recipes/range.ts";
import { mergeFormStyle } from "../recipes/form-control.ts";
import type { ElementSpec, StyleObject, StandardEventProps } from "../types.ts";

export interface RangeProps extends Pick<StandardEventProps, "onFocus" | "onBlur"> {
  style?: StyleObject;
  class?: string;
  value?: number;
  min?: number;
  max?: number;
  step?: number;
  onChange?: (value: number) => void;
  onInput?: (value: number) => void;
  disabled?: boolean;
  name?: string;
}

export function Range(props: RangeProps = {}): ElementSpec {
  // Authored via the JSX intrinsic path, which delegates to the SAME buildSpec()
  // a direct call used — same tag ("input"), same attr allowlist (type/min/max/
  // step/value/disabled/name, in that order, become attrs; everything else is
  // style/class/events), so the emitted spec is identical to the prior
  // `buildSpec("input", p, ["type", "min", "max", "step", "value", "disabled",
  // "name"])`.
  // - `type` is always "range".
  // - Bake v1's pixel-art slider chrome (track + square accent thumb + hover/
  //   active/disabled), caller `style` (e.g. width) merged on top.
  // - ORDER MATTERS: min/max/step must apply BEFORE value. A native range input
  //   clamps `value` to its CURRENT [min,max] (default 0–100) at the instant it's
  //   set, so applying value first clamps it against the wrong range (e.g.
  //   value=250 with min=200/max=300 clamps to 100, then widening the range can't
  //   un-clamp it). attrs preserves insertion order, and the impl iterates attrs
  //   in order, so listing the bounds first (as JSX attribute order here) is what
  //   keeps the value intact.
  return (
    <input
      type="range"
      min={props.min}
      max={props.max}
      step={props.step}
      value={props.value}
      disabled={props.disabled}
      name={props.name}
      style={mergeFormStyle(rangeStyle, props.style)}
      class={props.class}
      onChange={props.onChange}
      onInput={props.onInput}
      onFocus={props.onFocus}
      onBlur={props.onBlur}
    />
  ) as ElementSpec;
}
