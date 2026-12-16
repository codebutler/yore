// The classic scroll bar both renderers draw: a track with an accent rule on
// its inner edge, square end buttons with chevrons, and a flat accent thumb.
// The DOM generates its WebKit scroll bar sheet from these values
// (dom/scrollbar-css.ts); the Skia painter paints them directly.

import type { ThemeColor } from "./types.ts";

const accent = (light: number, dark: number): ThemeColor => ({
  light: { token: "accent", opacity: light },
  dark: { token: "accent", opacity: dark },
});

export const SCROLLBAR_DEFAULTS = {
  /** The gutter, and each end button's length. */
  size: 16,
  /** The compact gutter (`scrollbar: "thin"`, a thin scope). */
  thinSize: 10,
  /** Phone/touch slim gutter without chevron end buttons. */
  mobileSize: 6,
  /** Corner radius on the mobile slim thumb. */
  mobileThumbRadius: 3,
  track: { token: "scrollTrack" },
  /** The line along the track's inner edge, and the corner's two. */
  trackRule: accent(0.3, 0.25),
  thumb: accent(0.25, 0.18),
  thumbHover: accent(0.35, 0.3),
  button: accent(0.08, 0.05),
  buttonHover: accent(0.18, 0.15),
  /** The line between a button and the track. */
  buttonRule: accent(0.4, 0.35),
  /** The chevrons' stroke, in a 16-unit box. */
  arrow: { token: "foreground", opacity: 1 },
  arrowStroke: 1.3,
  /** Inside a paper window (a sticky note): the compact gutter, the paper's
   *  own thumb (`WindowFramePaperPalette.thumb`), and nothing painted while
   *  the window is inactive (the gutter stays reserved). Hovered, the DOM
   *  darkens the thumb by `thumbHoverBrightness`. */
  paper: { size: 10, thumbHoverBrightness: 0.9 },
} as const;

/** The end buttons' chevrons, as paths in a 16×16 box. */
export const SCROLLBAR_CHEVRONS = {
  up: "M 5 9 L 8 6 L 11 9",
  down: "M 5 7 L 8 10 L 11 7",
  left: "M 9 5 L 6 8 L 9 11",
  right: "M 7 5 L 10 8 L 7 11",
} as const;
