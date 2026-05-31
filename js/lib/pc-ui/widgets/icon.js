// Icon — registry-name → URL → Image. The "icon" concept is widget-
// level (the registry lookup), not a renderer primitive: backends
// just see an Image with a resolved src.
//
// `className` is optional and tacks onto the size + color style so
// app CSS (e.g. .cb-talk-signon-icon's larger size override) can
// re-target the Icon without knowing the emotion hash.
//
// `ref` / `hidden` / `title` ride alongside; the primitives layer's
// splitProps lifts them off the style payload onto the host element
// where h() reads them (so a Button's ref-callback can grab the icon
// element, etc.).

import { Image } from "../primitives.js";
import { resolveIconUrl } from "../../pc-ui-recipes/icon.js";

/**
 * @param {{
 *   name: string, size?: number, color?: string,
 *   className?: string, hidden?: any, title?: any, ref?: any,
 * }} props
 */
export function Icon(props) {
  const { name, size = 16, color, className, hidden, title, ref } = props;
  /** @type {Record<string, any>} */
  const style = { width: size, height: size };
  if (color != null) style.color = color;
  if (className != null) style.className = className;
  if (hidden != null) style.hidden = hidden;
  if (title != null) style.title = title;
  if (ref != null) style.ref = ref;
  return Image(style, resolveIconUrl(name));
}
