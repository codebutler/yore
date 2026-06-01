// Image — <img>, mask-able (icon glyphs). Also the surface a Canvas Skia result
// blits into (canvas backend concern — the DOM backend renders a plain <img>).
// Returns an inert ElementSpec (see ./spec.ts for the sandbox invariant).
import { buildSpec } from "./spec.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

export interface ImageProps {
  style?: StyleObject;
  class?: string;
  src?: string;
  alt?: string;
  width?: number;
  height?: number;
  onClick?: (e: MouseEvent) => void;
  children?: WidgetTree;
}

export function Image(props: ImageProps = {}): ElementSpec {
  return buildSpec("img", props as Record<string, unknown>, ["src", "alt", "width", "height"]);
}
