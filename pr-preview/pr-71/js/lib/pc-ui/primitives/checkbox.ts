// Checkbox — native <input type=checkbox>. Returns an inert ElementSpec (see
// ./spec.ts for the sandbox invariant).
import { buildSpec } from "./spec.ts";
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
  const p = { ...props, type: "checkbox" } as Record<string, unknown>;
  return buildSpec("input", p, ["type", "checked", "disabled", "name"]);
}
