// Icon — registry-name → URL → Image. The "icon" concept is widget-
// level (the registry lookup), not a renderer primitive: backends
// just see an Image with a resolved src.

import { Image } from "../primitives.js";
import { resolveIconUrl } from "../../pc-ui-recipes/icon.js";

/**
 * @param {{
 *   name: string, size?: number, color?: string,
 *   className?: string, hidden?: any,
 * }} props
 */
export function Icon(props) {
  const { name, size = 16, color, className, hidden } = props;
  /** @type {Record<string, any>} */
  const style = { width: size, height: size };
  if (color != null) style.color = color;
  if (className != null) style.className = className;
  if (hidden != null) style.hidden = hidden;
  return Image(style, resolveIconUrl(name));
}
