// DOM lowering of shared retained theme colors.
import type { ThemeColor } from "../types.ts";
import { themeChannelVar } from "./theme-channel.ts";

/** The custom properties a paper window's frame sets from its palette
 *  (window-frame-renderer.ts), and what each paper token is without one. */
export const PAPER_COLOR_PROPERTIES = {
  paper: { property: "--sticky-paper", fallback: "transparent" },
  ink: { property: "--sticky-ink", fallback: "rgb(var(--c-fg) / 1)" },
  paperLine: { property: "--sticky-line-color", fallback: "transparent" },
} as const;

export function cssColor(value: ThemeColor): string {
  if ("mix" in value) {
    return `color-mix(in srgb, ${cssColor(value.mix[0])} ${String(value.ratio * 100)}%, ${cssColor(value.mix[1])})`;
  }
  // `:root` declares `color-scheme: light dark`, so the browser picks the half
  // (and print pins it to light — see print-styles.ts).
  if ("light" in value) return `light-dark(${cssColor(value.light)}, ${cssColor(value.dark)})`;
  if ("token" in value && value.token === "inherit") return "inherit";
  if ("rgb" in value) {
    const [red, green, blue] = value.rgb;
    return `rgb(${String(red)} ${String(green)} ${String(blue)} / ${String(value.opacity)})`;
  }
  if ("opacity" in value) {
    return `rgb(var(${themeChannelVar(value.token)}) / ${String(value.opacity)})`;
  }
  if (value.token === "paper" || value.token === "ink" || value.token === "paperLine") {
    const { property, fallback } = PAPER_COLOR_PROPERTIES[value.token];
    return `var(${property}, ${fallback})`;
  }
  if (value.token === "scrollTrack") return "var(--bg-scroll-track)";
  return `var(--bg-${value.token})`;
}
