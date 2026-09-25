// Resolving a retained colour to the pixels it paints right now. DOM-side:
// kept out of css-color.ts, which the semantic GUI core imports.

import type { ThemeColor } from "./types.ts";
import { cssColor } from "./css-color.ts";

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
