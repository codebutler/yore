// A `px-` icon realized inline: its artwork as a mask over the text colour
// (`currentColor`), at its shared asset's URL. A pro icon (`.picon`) is drawn
// on a canvas instead (pro-icon-canvases.ts), so it carries no mask or fill.
// The `px-icon px-<name>` classes stay on the element as markers for that
// canvas and for probes; no stylesheet styles them.

import { iconAsset, LUMINANCE_ICONS } from "../icon-assets.ts";

/** The mask an icon draws with, or null for a pro icon or an unknown name. */
export function iconMaskUrl(name: string): string | null {
  const path = iconAsset(name);
  if (!path || path.endsWith(".picon")) return null;
  return new URL(`../../../../${path}`, import.meta.url).href;
}

const MASK_PROPERTIES = ["mask", "-webkit-mask", "mask-mode", "-webkit-mask-source-type"] as const;

/** Paint (or, with `name` null, clear) an icon on `element`. `fill` false
 *  leaves the background to the caller (a widget with an authored fill);
 *  `box` gives a free-standing inline icon its 1em box (a styled-text run). */
export function paintIconMask(
  element: HTMLElement,
  name: string | null | undefined,
  { fill = true, box = false, display = true, align = true } = {},
): void {
  const style = element.style;
  if (!name) {
    for (const property of MASK_PROPERTIES) style.removeProperty(property);
    return;
  }
  const url = iconMaskUrl(name);
  const pro = iconAsset(name)?.endsWith(".picon") ?? false;
  if (display) style.setProperty("display", "inline-block");
  if (align) style.setProperty("vertical-align", "-0.125em");
  if (box) {
    style.setProperty("width", "1em");
    style.setProperty("height", "1em");
    style.setProperty("flex", "none");
  }
  if (fill) style.setProperty("background-color", pro ? "transparent" : "currentColor");
  const mask = url ? `url("${url}") center/contain no-repeat` : "none";
  style.setProperty("mask", mask);
  style.setProperty("-webkit-mask", mask);
  if (LUMINANCE_ICONS.has(name)) {
    style.setProperty("mask-mode", "luminance");
    style.setProperty("-webkit-mask-source-type", "luminance");
  } else {
    style.removeProperty("mask-mode");
    style.removeProperty("-webkit-mask-source-type");
  }
}
