// Image — <img>, mask-able (icon glyphs). Also the surface a Canvas Skia result
// blits into (canvas backend concern — the DOM backend renders a plain <img>).
// Returns an inert ElementSpec (see ./spec.ts for the sandbox invariant).
import { mergeFormStyle } from "../recipes/form-control.ts";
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

// v1 stamps raster glyph / icon <img>s with `image-rendering: pixelated`
// (js/icon-glyph.js, the glyphs grid, buzz smileys, the v1 widget-gallery
// `image(s)` render) so pixel-art SVGs/PNGs scale crisply. Bake it as the
// default; caller `style` merges on top (caller wins).
const IMAGE_STYLE: StyleObject = { imageRendering: "pixelated" };

export function Image(props: ImageProps = {}): ElementSpec {
  return (
    <img
      src={props.src}
      alt={props.alt}
      width={props.width}
      height={props.height}
      style={mergeFormStyle(IMAGE_STYLE, props.style)}
      class={props.class}
      onClick={props.onClick}
    >
      {props.children}
    </img>
  ) as ElementSpec;
}
