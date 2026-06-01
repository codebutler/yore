// Range — native <input type=range>. Returns an inert ElementSpec (see ./spec.ts
// for the sandbox invariant).
import { buildSpec } from "./spec.ts";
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
  const p = { ...props, type: "range" } as Record<string, unknown>;
  // ORDER MATTERS: min/max/step must apply BEFORE value. A native range input
  // clamps `value` to its CURRENT [min,max] (default 0–100) at the instant it's
  // set, so applying value first clamps it against the wrong range (e.g.
  // value=250 with min=200/max=300 clamps to 100, then widening the range can't
  // un-clamp it). attrs preserves insertion order, and the impl iterates attrs
  // in order, so listing the bounds first is what keeps the value intact.
  return buildSpec("input", p, ["type", "min", "max", "step", "value", "disabled", "name"]);
}
