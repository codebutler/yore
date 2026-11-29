// Colours as the form stores them: a Color's text (a theme colour, a hex, or
// a light/dark pair), the value a script reads, and the paint. A control's
// colours are its widget's own (`background`/`foreground`); the form's
// BackColor still goes through here until G1.3c-2c.

import { Color } from "../../../gui/toolkit.ts";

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
  return color
    ? {
        token: color.token,
        light: color.light,
        dark: color.dark,
        isTheme: color.isTheme,
        isAdaptive: color.isAdaptive,
        opacity: color.opacity,
      }
    : null;
}

/** The colour a colour property's value names, or null when it is not one. */
export function colorOf(value: unknown): Color | null {
  return typeof value === "string" ? Color.parse(value) : null;
}

/** What a rejected colour is told it should look like. */
export const COLOR_TEXT_HINT = 'a theme colour ("accent"), "#336699" or "#336699/#88aadd"';
