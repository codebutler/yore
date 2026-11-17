import { requiredValue as checkedInvariant } from "../required-value.ts";
import type { ThemeColor } from "./types.ts";

type ThemeChannel = Extract<ThemeColor, { token: string; opacity: number }>["token"];

function isChannel(value: unknown): value is ThemeChannel {
  return (
    value === "accent" ||
    value === "foreground" ||
    value === "background" ||
    value === "warning" ||
    value === "success" ||
    value === "danger" ||
    value === "share"
  );
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function unit(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}
function rgbChannel(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 255;
}

/** Persisted rich-document colors retain semantic theme references. Validate and
 * copy before a caller can mutate an accepted caret override. */
export function normalizeRichTextColor(value: unknown): ThemeColor {
  const active = new Set<object>();
  const visit = (color: unknown, nested = false): ThemeColor => {
    if (!isRecord(color) || active.has(color)) throw new Error("Invalid rich text color");
    active.add(color);
    try {
      if ("mix" in color) {
        if (!Array.isArray(color.mix) || color.mix.length !== 2 || !unit(color.ratio))
          throw new Error("Invalid rich text color mix");
        const parts: readonly unknown[] = color.mix;
        return Object.freeze({
          mix: Object.freeze([visit(parts[0], true), visit(parts[1], true)] as const),
          ratio: color.ratio,
        });
      }
      if ("light" in color)
        return Object.freeze({ light: visit(color.light, true), dark: visit(color.dark, true) });
      if ("rgb" in color) {
        if (!Array.isArray(color.rgb)) throw new Error("Invalid rich text RGB color");
        const rgb: readonly unknown[] = color.rgb;
        if (rgb.length !== 3 || !rgb.every(rgbChannel) || !unit(color.opacity))
          throw new Error("Invalid rich text RGB color");
        return Object.freeze({
          rgb: Object.freeze([
            checkedInvariant(rgb[0], "red channel"),
            checkedInvariant(rgb[1], "green channel"),
            checkedInvariant(rgb[2], "blue channel"),
          ] as const),
          opacity: color.opacity,
        });
      }
      if ("opacity" in color) {
        if (!isChannel(color.token) || !unit(color.opacity))
          throw new Error("Invalid rich text theme color");
        return Object.freeze({ token: color.token, opacity: color.opacity });
      }
      const token = color.token;
      if (
        (token !== "window" && token !== "button" && token !== "input" && token !== "inherit") ||
        (nested && token === "inherit")
      )
        throw new Error("Invalid rich text color token");
      return Object.freeze({ token });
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
