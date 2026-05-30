// Icon — registry-name → URL → Image. The "icon" concept is widget-
// level (the registry lookup), not a renderer primitive: backends
// just see an Image with a resolved src.

import { Image } from "../primitives.js";
import { resolveIconUrl } from "../../pc-ui-recipes/icon.js";

/** @param {{name: string, size?: number, color?: string}} props */
export function Icon(props) {
  const { name, size = 16, color } = props;
  const style = { width: size, height: size };
  if (color != null) style.color = color;
  return Image(style, resolveIconUrl(name));
}
