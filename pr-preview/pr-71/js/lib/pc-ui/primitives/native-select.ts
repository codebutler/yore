// NativeSelect — native <select>. The browser owns the dropdown, keyboard nav,
// a11y. `options` is structured data (not a DOM attribute). Returns an inert
// ElementSpec (see ./spec.ts for the sandbox invariant).
import { buildSpec } from "./spec.ts";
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
  const spec = buildSpec("select", props as unknown as Record<string, unknown>, [
    "value", "disabled", "name",
  ]);
  // options is structured data, not a DOM attribute — it goes on the typed
  // `host` channel (the impl builds <option> children from it).
  spec.host = { ...(spec.host ?? {}), options: props.options ?? [] };
  return spec;
}
