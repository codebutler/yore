// A `px-` icon realized inline: its artwork as a mask over the text colour
// (`currentColor`), at its shared asset's URL. A pro icon (`.picon`) is drawn
// on a canvas instead (pro-icon-canvases.ts), so it carries no mask or fill.
// The `px-icon px-<name>` classes stay on the element as markers for that
// canvas and for probes; no stylesheet styles them.

import { iconAsset, lagoonTintMask, lagoonIconAsset, LUMINANCE_ICONS } from "../icon-assets.ts";

/** The mask an icon draws with, or null for a pro icon or an unknown name. */
export function iconMaskUrl(name: string): string | null {
  const path = iconAsset(name);
  if (!path || path.endsWith(".picon")) return null;
  return new URL(`../../../../${path}`, import.meta.url).href;
}

const MASK_PROPERTIES = ["mask", "-webkit-mask", "mask-mode", "-webkit-mask-source-type"] as const;

const tints = new WeakMap<HTMLElement, HTMLElement>();

function paintTint(element: HTMLElement, asset: string | undefined) {
  let tint = tints.get(element);
  if (!asset) {
    if (tint) {
      tint.remove();
      tints.delete(element);
    }
    return;
  }
  if (!tint) {
    tint = element.ownerDocument.createElement("span");
    Object.assign(tint.style, {
      display: "block",
      width: "100%",
      height: "100%",
      opacity: "var(--lagoon-art, 0)",
      backgroundColor: "currentColor",
    });
    tints.set(element, tint);
    element.append(tint);
  }
  tint.style.mask = `url("${new URL(`../../../../${asset}`, import.meta.url).href}") center/contain no-repeat`;
}

/** Paint (or, with `name` null, clear) an icon on `element`. `fill` false
 *  leaves the background to the caller (a widget with an authored fill);
 *  `box` gives a free-standing inline icon its 1em box (a styled-text run). */
export function paintIconMask(
  element: HTMLElement,
  name: string | null | undefined,
  { fill = true, box = false, display = true, align = true } = {},
  artwork?: string,
): void {
  const style = element.style;
  const sprite = name && fill ? (artwork ?? lagoonIconAsset(name)) : undefined;
  paintTint(element, sprite && name ? lagoonTintMask(name) : undefined);
  if (sprite) {
    const src = new URL(`../../../../${sprite}`, import.meta.url).href;
    style.setProperty("background-image", `var(--lagoon-image, url("${src}"))`);
    style.setProperty("background-size", "contain");
    style.setProperty("background-position", "center");
    style.setProperty("background-repeat", "no-repeat");
  } else if (style.getPropertyValue("background-image").startsWith("var(--lagoon-image")) {
    for (const key of ["image", "size", "position", "repeat", "color"])
      style.removeProperty(`background-${key}`);
  }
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
  if (fill)
    style.setProperty(
      "background-color",
      pro ? "transparent" : sprite ? "var(--lagoon-fill, currentColor)" : "currentColor",
    );
  const base = url ? `url("${url}") center/contain no-repeat` : "none";
  const mask = sprite ? `var(--lagoon-mask, ${base})` : base;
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
