// Colours as the form stores them: a Color's text (a theme colour, a hex, or
// a light/dark pair), the value a script reads, and the paint. A control's
// colours are its widget's own (`background`/`foreground`); the form's
// BackColor still goes through here until G1.3c-2c.

import { Color, colorPaint, type ThemeColor } from "../../../gui/toolkit.ts";

/**
 * A colour property's value, canonicalized: `Color` text — a theme colour
 * (`accent`), a hex (`#336699`) or a light/dark pair (`#336699/#88aadd`) —
 * or null when it is not a colour. Stored and written to YAML as is, so a
 * theme colour stays a token and follows the accent and mode.
 */
export function colorText(value: unknown): string | null {
  if (typeof value === "string") return Color.parse(value)?.toString() ?? null;
  // A Color value from a script arrives as its fields.
  if (value && typeof value === "object") {
    const { token, light, dark } = value as { token?: unknown; light?: unknown; dark?: unknown };
    const text =
      typeof token === "string" && token
        ? token
        : typeof light === "string" && typeof dark === "string"
          ? light === dark
            ? light
            : `${light}/${dark}`
          : "";
    return Color.parse(text)?.toString() ?? null;
  }
  return null;
}

/** A stored colour's text as the Color value a script reads (its fields),
 *  or null for the control's default. */
export function colorFields(value: unknown) {
  const color = typeof value === "string" ? Color.parse(value) : null;
  return color ? { ...color } : null;
}

/** The paint for a colour property's value, or null when it is not one. A
 *  theme colour or a pair stays live (see `colorPaint`). */
export function colorPaintOf(value: unknown): ThemeColor | null {
  const color = typeof value === "string" ? Color.parse(value) : null;
  return color ? colorPaint(color) : null;
}

/** What a rejected colour is told it should look like. */
export const COLOR_TEXT_HINT = 'a theme colour ("accent"), "#336699" or "#336699/#88aadd"';
