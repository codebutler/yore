import { propertyAt } from "../../std/record.ts";
// Which bundled typeface a vector text shape's CSS family list means. Pure:
// the Skia renderer draws a text shape in it, and the toolkit's in-place
// text field (whose typography is a closed set of roles) edits in it.

import type { TypographyState } from "./types.ts";

type FontRole = NonNullable<TypographyState["family"]>;

/** Bundled faces by the name a CSS family list spells them with. */
const NAMED_ROLES: Readonly<Record<string, FontRole>> = {
  vt323: "ui",
  "monaspace krypton": "mono",
  "share tech mono": "technical",
  "bitcount single ink": "display",
  cairo: "prose",
  "instrument serif": "serif",
  "chakra petch": "heading",
  "comic neue": "handwriting",
};

/** CSS generic families, in the order a role is tried for each. */
const GENERIC_ROLES: Readonly<Record<string, readonly FontRole[]>> = {
  monospace: ["mono", "code"],
  "ui-monospace": ["mono", "code"],
  serif: ["serif"],
  "ui-serif": ["serif"],
  "sans-serif": ["prose"],
  "system-ui": ["ui"],
  "ui-sans-serif": ["prose"],
  cursive: ["handwriting"],
};

/**
 * The bundled typeface role a text shape's CSS family list draws in, read
 * the way CSS reads a list: the first family the host has wins. A family
 * with no bundled face (Georgia), or whose role the host lacks, is passed
 * over, and a list with none at all draws in the UI face.
 */
export function vectorFontRole(fontFamily: string, has: (role: FontRole) => boolean): FontRole {
  for (const raw of fontFamily.split(",")) {
    const name = raw
      .trim()
      .replace(/^["']|["']$/g, "")
      .toLowerCase();
    const named = propertyAt(NAMED_ROLES, name);
    if (named && has(named)) return named;
    for (const role of GENERIC_ROLES[name] ?? []) if (has(role)) return role;
  }
  return "ui";
}
