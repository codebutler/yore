// Icon widget — an SVG-mask glyph (spec §Icons; CLAUDE.md §Icons).
//
// Emotion-only: emits a <span> whose `background-color` (the tint) is masked by
// the glyph SVG, the URL resolved by recipes/icon.ts. NO px-* class, NO
// icons.css — the v2 CSS model is emotion-only (see base-sheets.ts). This is a
// faithful style:{} port of v1's `.px-icon` rule (display:inline-block;
// width/height:1em; vertical-align:-0.125em; background-color:currentColor;
// mask: var(--icon) center/contain no-repeat). NEVER a text character or emoji —
// glyphs are SVG masks only.
//
// `name` → the SVG URL via resolveIconUrl (pixelarticons default; "set:name" or
// an alias for the other sets). `size` sizes the box (px). `color` overrides the
// tint; by default the glyph follows the inherited text color (currentColor), so
// an icon inside a button / hover context tints with its surroundings, as in v1.
//
// Thin composition over Text (<span>). Pure data builder, no DOM.
import { Text } from "../primitives.ts";
import { resolveIconUrl } from "../recipes/icon.ts";
import type { ElementSpec, StyleObject } from "../types.ts";

export interface IconProps {
  // Glyph name: "trash", "px-trash", "set:name" — resolved by recipes/icon.ts.
  name: string;
  // Box size in px (width + height).
  size?: number;
  // Tint = the masked background-color. Defaults to currentColor so the glyph
  // follows the surrounding text color (matches v1's .px-icon).
  color?: string;
  style?: StyleObject;
  title?: string;
}

export function Icon(props: IconProps): ElementSpec {
  const size = props.size ?? 16;
  const url = resolveIconUrl(props.name);
  // Quote the URL so paths with parens/spaces stay valid. A null url (empty or
  // unresolvable name) yields no mask — an empty inline box, not a broken glyph.
  const mask = url ? `url("${url}") center / contain no-repeat` : undefined;
  const style: StyleObject = {
    display: "inline-block",
    width: `${size}px`,
    height: `${size}px`,
    verticalAlign: "-0.125em",
    backgroundColor: props.color ?? "currentColor",
    // v1 `.px-icon` carries `flex: 0 0 auto` so the glyph never grows/shrinks
    // when it sits inside a flex container (buttons, toolbars, list rows).
    flex: "0 0 auto",
    ...(mask ? { WebkitMask: mask, mask } : {}),
    ...(props.style ?? {}),
  };
  // Authored via JSX over the Text primitive — the capitalized <Text/> tag routes
  // through the component fn (the same `Text({ style, title })` call), so the
  // emitted spec is identical to the prior direct call: a masked <span> with the
  // computed style, only `title` as an attr, and no children.
  return (<Text style={style} title={props.title} />) as ElementSpec;
}
