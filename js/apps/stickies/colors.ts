// colors.ts — the sticky paper palette as DATA (no stylesheet). The
// hardcoded palette is deliberate: stickies are physical-object metaphors,
// not part of the theme system — dark mode uses a deeper paper tone rather
// than inverting to blueprint chrome, so the metaphor reads in both modes.
//
// stickies-window.ts applies a palette to a window as INLINE custom
// properties on the window host (custom properties inherit through the
// shadow boundary for free); view.ts's widgets and the system paper-skin
// chrome (sdk/gui/window-surface.ts's `FRAME_CSS`, `.yore-window[skin="paper"]`)
// read them back via var(...). Headless-importable per the bun-test rule:
// pure data + lookups.

export interface PaperPalette {
  /** rgb components, same shape as the global `--c-accent` token — every
   *  `rgb(var(--c-accent) / α)` site in the system chrome picks it up. */
  accent: string;
  /** The note body fill (also the color-picker swatch). */
  paper: string;
  /** The note text color. */
  ink: string;
  /** The scrollbar thumb (`--paper-thumb`, read by the paper-skin rules). */
  thumb: string;
}

interface PaperColorway {
  light: PaperPalette;
  dark: PaperPalette;
}

export const PAPER_COLORWAYS: Record<string, PaperColorway> = {
  yellow: {
    light: { accent: "200 168 0", paper: "#fff8c4", ink: "#4a3b00", thumb: "#c8a800" },
    dark: { accent: "138 122 64", paper: "#3a3416", ink: "#f0e29a", thumb: "#8a7a40" },
  },
  pink: {
    light: { accent: "215 96 144", paper: "#ffd0e0", ink: "#4a1a2a", thumb: "#d76090" },
    dark: { accent: "160 80 120", paper: "#3e1c28", ink: "#f5cad8", thumb: "#a05078" },
  },
  green: {
    light: { accent: "122 176 80", paper: "#d6f3c2", ink: "#1f3a0f", thumb: "#7ab050" },
    dark: { accent: "90 128 64", paper: "#1f3a16", ink: "#d6f3c2", thumb: "#5a8040" },
  },
  blue: {
    light: { accent: "74 143 200", paper: "#c8e6ff", ink: "#0f2a4a", thumb: "#4a8fc8" },
    dark: { accent: "74 112 152", paper: "#15314c", ink: "#c8e6ff", thumb: "#4a7098" },
  },
  purple: {
    light: { accent: "140 102 200", paper: "#e4d6ff", ink: "#2a1a4a", thumb: "#8c66c8" },
    dark: { accent: "106 80 152", paper: "#2a1c4a", ink: "#e4d6ff", thumb: "#6a5098" },
  },
  gray: {
    light: { accent: "138 138 138", paper: "#e6e6e6", ink: "#2a2a2a", thumb: "#8a8a8a" },
    dark: { accent: "112 112 112", paper: "#2a2a2a", ink: "#d9d9d9", thumb: "#707070" },
  },
};

/** Ruled-line tint for the note body — theme-flipping, not per-color. */
export const PAPER_LINE = { light: "rgb(0 0 0 / 0.1)", dark: "rgb(255 255 255 / 0.1)" };

export function paperPalette(color: string | undefined, dark: boolean): PaperPalette {
  const colorway = PAPER_COLORWAYS[color ?? "yellow"] ?? PAPER_COLORWAYS.yellow;
  return dark ? colorway.dark : colorway.light;
}
