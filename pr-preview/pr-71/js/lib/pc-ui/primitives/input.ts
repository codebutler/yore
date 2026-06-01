// Input — native <input>. The browser owns IME, mobile keyboards, a11y,
// validation. `value`/`onChange`/`onInput` etc. pass straight through. Returns
// an inert ElementSpec (see ./spec.ts for the sandbox invariant).
import { buildSpec } from "./spec.ts";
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

const INPUT_ATTRS = [
  "type", "value", "placeholder", "autofocus", "readOnly", "disabled",
  "inputMode", "autocomplete", "name", "min", "max", "step",
] as const;

export function Input(props: InputProps = {}): ElementSpec {
  const p = { ...props } as Record<string, unknown>;
  if (p.type === undefined) p.type = "text";
  return buildSpec("input", p, INPUT_ATTRS);
}
