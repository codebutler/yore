// Text — <span>, inline or block (style-driven). Returns an inert ElementSpec
// (see ./spec.ts for the sandbox invariant).
import { buildSpec } from "./spec.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

export interface TextProps {
  style?: StyleObject;
  class?: string;
  title?: string;
  children?: WidgetTree;
}

export function Text(props: TextProps = {}): ElementSpec {
  return buildSpec("span", props as Record<string, unknown>, ["title"]);
}
