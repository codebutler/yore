// Img — the Media-group raster image widget (spec §Widget catalog, "Media").
// A thin composition over the Image primitive that adds `fit` (CSS object-fit)
// and a fixed box, matching v1's most common bare-<img> usage (Quick Look image
// preview, the Glyphs color-set grid, Buzz avatars/smileys, the clipart picker,
// Flick frames) — every one of those renders a native <img> with object-fit and
// `image-rendering: pixelated`.
//
// chrome-only parity target: the comparable surface is the box sizing + fit
// (the bitmap pixels themselves are out of scope). Faithful to v1's
// widget-gallery `img(s)` render (scripts/visual/widgets/v1-gallery/boot.js):
//   <img src width height style="object-fit:<fit>; image-rendering:pixelated">
//
// Emotion-only (the v2 CSS model): all visual is `style:{}` — NO `.cb-*`/`px-*`
// class hooks. `image-rendering: pixelated` comes for free from the Image
// primitive's baked default; this widget adds object-fit + the explicit box.
import { Image } from "../primitives.ts";
import type { ElementSpec, StyleObject } from "../types.ts";

export type ImgFit = "contain" | "cover" | "fill" | "none" | "scale-down";

export interface ImgProps {
  src: string;
  alt?: string;
  width?: number;
  height?: number;
  // CSS object-fit for how the bitmap sits in the box (default "contain", the
  // shared raster-glyph treatment in css/base.css + the v1 img(s) sample).
  fit?: ImgFit;
  style?: StyleObject;
  onClick?: (e: MouseEvent) => void;
}

export function Img(props: ImgProps): ElementSpec {
  const fit = props.fit ?? "contain";
  const style: StyleObject = { objectFit: fit };
  // An explicit box when sized (mirrors v1's width/height attrs as a CSS box too,
  // so object-fit has a frame to fit within).
  if (props.width !== undefined) style.width = `${props.width}px`;
  if (props.height !== undefined) style.height = `${props.height}px`;
  // Authored as a component JSX element — the capitalized <Image .../> routes
  // through the Image component fn (the same call the function form made), so
  // the emitted spec is identical.
  return (
    <Image
      src={props.src}
      alt={props.alt}
      width={props.width}
      height={props.height}
      onClick={props.onClick}
      // image-rendering: pixelated is the Image primitive's baked default; the
      // caller's style merges last so per-call overrides still win.
      style={{ ...style, ...(props.style ?? {}) }}
    />
  ) as ElementSpec;
}
