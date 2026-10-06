// DOM lowering of shared retained theme colors.
import type { ThemeColor } from "../types.ts";
import { themeChannelVar } from "./theme-channel.ts";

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
