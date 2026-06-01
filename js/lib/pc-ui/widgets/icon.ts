// Icon widget — an SVG-mask glyph (spec §Icons; CLAUDE.md §Icons).
//
// Maps `name` → the `px-<name>` mask class defined once in css/icons.css (the
// `.px-icon` base is a 1em inline-block whose `background-color: currentColor`
// is masked by the glyph SVG). NEVER a text character or emoji — glyphs are SVG
// masks only. `size` sizes the box (px); `color` tints the mask (it is the
// `currentColor` source, defaulting to the fg token).
//
// Adding a NEW glyph is unchanged from v1: drop the SVG in img/icons/<set>/,
// run scripts/build-icon-manifest.py, register a `px-<name>` class in
// css/icons.css. This widget only references existing classes.
//
// Thin composition over Text (<span>). Pure data builder, no DOM.
import { Text } from "../primitives.ts";
import type { ElementSpec, StyleObject } from "../types.ts";

export interface IconProps {
  // The glyph basename: "trash" → class "px-trash".
  name: string;
  // Box size in px (sets width/height/font-size so the 1em mask scales).
  size?: number;
  // currentColor source for the mask tint. Defaults to the fg token.
  color?: string;
  style?: StyleObject;
  class?: string;
  title?: string;
}

export function Icon(props: IconProps): ElementSpec {
  const size = props.size ?? 16;
  const cls = `px-icon px-${props.name}`;
  const style: StyleObject = {
    width: `${size}px`,
    height: `${size}px`,
    fontSize: `${size}px`,
    color: props.color ?? "rgb(var(--c-fg))",
    ...(props.style ?? {}),
  };
  return Text({
    style,
    class: props.class ? `${cls} ${props.class}` : cls,
    title: props.title,
  });
}
