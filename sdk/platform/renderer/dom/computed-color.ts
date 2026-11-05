// Resolving a retained colour to the pixels it paints right now. DOM-side:
// kept out of css-color.ts, which the semantic GUI core imports.

import type { ThemeColor, RgbColor } from "../types.ts";
import { cssColor } from "./css-color.ts";
import { prefersDarkMode } from "../../preferences.ts";
import { skiaColor } from "../skia-values.ts";

/** The `#rrggbb` a colour paints right now inside `within` (its accent, its
 *  colour scheme) — for pixels, which cannot hold a token. Alpha is dropped. */
export function computedHex(within: Element, value: ThemeColor): string {
  if ("rgb" in value)
    return `#${value.rgb.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
  const probe = within.ownerDocument.createElement("span");
  probe.style.color = cssColor(value);
  probe.style.display = "none";
  within.append(probe);
  const channels = (getComputedStyle(probe).color.match(/[\d.]+/g) ?? []).slice(0, 3);
  probe.remove();
  return `#${channels.map((c) => Math.round(Number(c)).toString(16).padStart(2, "0")).join("")}`.padEnd(
    7,
    "0",
  );
}

/** The mode a colour resolves in at `element`: a subtree's `colorScheme`
 *  preview when it is under one, else the desktop's. */
export function schemeAt(element: Element): "light" | "dark" {
  const scheme = getComputedStyle(element).colorScheme.trim();
  if (scheme === "dark" || scheme === "light") return scheme;
  return prefersDarkMode() ? "dark" : "light";
}

/** Resolve a semantic colour, including alpha, to raster channels. CSS colour
 * parsing stays in the browser; Painter never tries to parse CSS syntax. */
export function computedRgba(within: Element, value: ThemeColor): RgbColor {
  if ("rgb" in value) return value;
  const probe = within.ownerDocument.createElement("span");
  probe.style.color = cssColor(value);
  probe.style.display = "none";
  within.append(probe);
  try {
    const sample = new OffscreenCanvas(1, 1).getContext("2d");
    if (!sample) throw new Error("Canvas colour resolution is unavailable");
    sample.fillStyle = getComputedStyle(probe).color;
    sample.fillRect(0, 0, 1, 1);
    const [r, g, b, alpha] = skiaColor(sample.getImageData(0, 0, 1, 1).data);
    return { rgb: [r, g, b], opacity: alpha / 255 };
  } finally {
    probe.remove();
  }
}
