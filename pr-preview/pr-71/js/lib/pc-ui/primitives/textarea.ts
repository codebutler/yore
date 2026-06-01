// TextArea — native <textarea>. The browser owns IME, mobile keyboards, a11y.
// Returns an inert ElementSpec (see ./spec.ts for the sandbox invariant).
import { buildSpec } from "./spec.ts";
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

const TEXTAREA_ATTRS = [
  "value", "placeholder", "autofocus", "readOnly", "disabled", "name", "rows", "wrap",
] as const;

export function TextArea(props: TextAreaProps = {}): ElementSpec {
  return buildSpec("textarea", props as Record<string, unknown>, TEXTAREA_ATTRS);
}
