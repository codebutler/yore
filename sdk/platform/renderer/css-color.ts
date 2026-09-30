// The one lowering of a retained `ThemeColor` to a CSS colour value.
//
// Theme tokens stay CSS custom properties and an adaptive pair stays a
// `light-dark()`, so the browser re-resolves both whenever the accent or the
// colour scheme changes — nothing has to repaint. Shared by the DOM renderer
// and the vector canvas surface; never hand a result to a 2D context, which
// cannot resolve `var()`.

import type { RgbColor, ThemeColor } from "./types.ts";
import type { Color } from "../../std/color.ts";
import { themeChannelVar } from "./theme-channel.ts";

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

export function cssColor(value: ThemeColor): string {
  if ("mix" in value) {
    return `color-mix(in srgb, ${cssColor(value.mix[0])} ${value.ratio * 100}%, ${cssColor(value.mix[1])})`;
  }
  // `:root` declares `color-scheme: light dark`, so the browser picks the half
  // (and print pins it to light — see print-styles.ts).
  if ("light" in value) return `light-dark(${cssColor(value.light)}, ${cssColor(value.dark)})`;
  if ("token" in value && value.token === "inherit") return "inherit";
  if ("rgb" in value) {
    const [red, green, blue] = value.rgb;
    return `rgb(${red} ${green} ${blue} / ${value.opacity})`;
  }
  if ("opacity" in value) {
    return `rgb(var(${themeChannelVar(value.token)}) / ${value.opacity})`;
  }
  return `var(--bg-${value.token})`;
}
