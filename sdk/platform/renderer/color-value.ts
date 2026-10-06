// Convert semantic Color values to shared retained paint. No CSS or host state.
import type { RgbColor, ThemeColor } from "./types.ts";
import type { Color } from "../../std/color.ts";

function hexPaint(hex: string, opacity: number): RgbColor {
  const n = Number.parseInt(hex.slice(1), 16);
  return { rgb: [(n >> 16) & 255, (n >> 8) & 255, n & 255], opacity };
}

/**
 * The retained paint for a `Color` value (sdk/std/color.ts). A theme colour
 * stays its token and an adaptive colour stays a light/dark pair, so the
 * renderer resolves the current accent and mode each time it paints.
 * The colour's own opacity, times `opacity`, scales every half. The toolkit
 * exposes it as `colorPaint`.
 */
export function colorThemeValue(color: Color, scale = 1): ThemeColor {
  const opacity = color.opacity * scale;
  switch (color.token) {
    case "":
      return color.light === color.dark
        ? hexPaint(color.light, opacity)
        : { light: hexPaint(color.light, opacity), dark: hexPaint(color.dark, opacity) };
    case "window":
    case "button":
    case "input": {
      const surface: ThemeColor = { token: color.token };
      return opacity >= 1
        ? surface
        : { mix: [surface, { rgb: [0, 0, 0], opacity: 0 }], ratio: opacity };
    }
    case "accent":
    case "foreground":
    case "background":
    case "warning":
    case "success":
    case "danger":
    case "share":
      return { token: color.token, opacity };
    default:
      throw new Error(`colorThemeValue: unknown theme colour ${color.token}`);
  }
}
