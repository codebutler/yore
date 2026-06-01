// Radio — native <input type=radio>. Returns an inert ElementSpec (see ./spec.ts
// for the sandbox invariant).
import { buildSpec } from "./spec.ts";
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
  const p = { ...props, type: "radio" } as Record<string, unknown>;
  return buildSpec("input", p, ["type", "checked", "disabled", "name", "value"]);
}
