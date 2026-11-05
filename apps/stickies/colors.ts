// colors.ts — the sticky paper palette as DATA (no stylesheet). The
// hardcoded palette is deliberate: stickies are physical-object metaphors,
// not part of the theme system — dark mode uses a deeper paper tone rather
// than inverting to blueprint chrome, so the metaphor reads in both modes.
//
// stickies-window.ts retains one typed appearance on the semantic Window.
// Renderers consume the owned accent; the DOM renderer also realizes the
// paper, ink, line, and thumb colors as inherited custom properties.
// Headless-importable per the bun-test rule: pure data + lookups.

import type { RgbColor } from "../../sdk/gui/toolkit.ts";
import type { WindowFramePaperPalette } from "../../sdk/platform/renderer/types.ts";

// The window frame's paper palette is renderer paint (RgbColor), not a
// program colour: stickies hand it straight to the frame.
const hexPaint = (hex: string): RgbColor => {
  const n = Number.parseInt(hex.slice(1), 16);
  return { rgb: [(n >> 16) & 255, (n >> 8) & 255, n & 255], opacity: 1 };
};

export type PaperPalette = Omit<WindowFramePaperPalette, "lineColor">;

const palette = (
  accent: readonly [number, number, number],
  paper: string,
  ink: string,
  thumb: string,
): PaperPalette => ({
  accent: { rgb: accent, opacity: 1 },
  paper: hexPaint(paper),
  ink: hexPaint(ink),
  thumb: hexPaint(thumb),
});

interface PaperColorway {
  light: PaperPalette;
  dark: PaperPalette;
}

export const PAPER_COLORWAYS: Record<string, PaperColorway> = {
  yellow: {
    light: palette([200, 168, 0], "#fff8c4", "#4a3b00", "#c8a800"),
    dark: palette([138, 122, 64], "#3a3416", "#f0e29a", "#8a7a40"),
  },
  pink: {
    light: palette([215, 96, 144], "#ffd0e0", "#4a1a2a", "#d76090"),
    dark: palette([160, 80, 120], "#3e1c28", "#f5cad8", "#a05078"),
  },
  green: {
    light: palette([122, 176, 80], "#d6f3c2", "#1f3a0f", "#7ab050"),
    dark: palette([90, 128, 64], "#1f3a16", "#d6f3c2", "#5a8040"),
  },
  blue: {
    light: palette([74, 143, 200], "#c8e6ff", "#0f2a4a", "#4a8fc8"),
    dark: palette([74, 112, 152], "#15314c", "#c8e6ff", "#4a7098"),
  },
  purple: {
    light: palette([140, 102, 200], "#e4d6ff", "#2a1a4a", "#8c66c8"),
    dark: palette([106, 80, 152], "#2a1c4a", "#e4d6ff", "#6a5098"),
  },
  gray: {
    light: palette([138, 138, 138], "#e6e6e6", "#2a2a2a", "#8a8a8a"),
    dark: palette([112, 112, 112], "#2a2a2a", "#d9d9d9", "#707070"),
  },
};

/** Ruled-line tint for the note body — theme-flipping, not per-color. */
export const PAPER_LINE: { light: RgbColor; dark: RgbColor } = {
  light: { rgb: [0, 0, 0], opacity: 0.1 },
  dark: { rgb: [255, 255, 255], opacity: 0.1 },
};

export function paperPalette(color: string | undefined, dark: boolean): PaperPalette {
  const colorway = PAPER_COLORWAYS[color ?? "yellow"] ?? PAPER_COLORWAYS.yellow;
  if (!colorway) throw new Error("Sticky paper color palette is empty");
  return dark ? colorway.dark : colorway.light;
}
