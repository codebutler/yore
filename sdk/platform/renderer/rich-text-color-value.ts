import type { ThemeColor } from "./types.ts";

const channels = new Set([
  "accent",
  "foreground",
  "background",
  "warning",
  "success",
  "danger",
  "share",
]);
const unit = (value: number): boolean => Number.isFinite(value) && value >= 0 && value <= 1;

/** Persisted rich-document colors retain semantic theme references. Validate and
 * copy before a caller can mutate an accepted caret override. */
export function normalizeRichTextColor(value: ThemeColor): ThemeColor {
  const active = new Set<object>();
  const visit = (color: ThemeColor, nested = false): ThemeColor => {
    if (!color || typeof color !== "object" || active.has(color))
      throw new Error("Invalid rich text color");
    active.add(color);
    try {
      if ("mix" in color) {
        if (!Array.isArray(color.mix) || color.mix.length !== 2 || !unit(color.ratio))
          throw new Error("Invalid rich text color mix");
        return Object.freeze({
          mix: Object.freeze([visit(color.mix[0], true), visit(color.mix[1], true)]) as readonly [
            ThemeColor,
            ThemeColor,
          ],
          ratio: color.ratio,
        });
      }
      if ("light" in color)
        return Object.freeze({ light: visit(color.light, true), dark: visit(color.dark, true) });
      if ("rgb" in color) {
        if (
          !Array.isArray(color.rgb) ||
          color.rgb.length !== 3 ||
          !color.rgb.every(
            (channel) => Number.isFinite(channel) && channel >= 0 && channel <= 255,
          ) ||
          !unit(color.opacity)
        )
          throw new Error("Invalid rich text RGB color");
        return Object.freeze({
          rgb: Object.freeze([...color.rgb]) as readonly [number, number, number],
          opacity: color.opacity,
        });
      }
      if ("opacity" in color) {
        if (!channels.has(color.token) || !unit(color.opacity))
          throw new Error("Invalid rich text theme color");
        return Object.freeze({ token: color.token, opacity: color.opacity });
      }
      if (
        !["window", "button", "input", "inherit"].includes(color.token) ||
        (nested && color.token === "inherit")
      )
        throw new Error("Invalid rich text color token");
      return Object.freeze({ token: color.token });
    } finally {
      active.delete(color);
    }
  };
  return visit(value);
}

export const richTextColorAttribute = "data-yore-text-color";

/** A semantic document attribute, not a host CSS value. */
export function richTextColorValue(color: ThemeColor): string {
  return JSON.stringify(normalizeRichTextColor(color));
}
export function decodeRichTextColor(value: string): ThemeColor {
  return normalizeRichTextColor(JSON.parse(value));
}
