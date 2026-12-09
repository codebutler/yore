// The map's inks: the theme colours the map worker (map-worker.ts) draws
// with, shared with the Layers panel's legend so a sample can never drift
// from the line it stands for. Theme tokens, so dark mode and the accent
// repaint both. Pure (loads in a worker and headless).

import { Color } from "../../sdk/std/color.ts";
import type { FlagTone, MapInk } from "./map-frame.ts";

export const INKS: Readonly<Record<MapInk, Color>> = {
  land: Color.window,
  water: Color.accent.withOpacity(0.2),
  road: Color.accent.withOpacity(0.85),
  ink: Color.foreground,
  // The route: amber over a dark casing, so it reads on land, water and
  // roads alike in either theme.
  route: Color.warning,
  casing: Color.black.withOpacity(0.6),
  // The selected itinerary step, overdrawn down the route's line.
  highlight: Color.white,
  // Ferry routes cross water, so the water ink itself (the sea's colour)
  // would vanish: a stronger tint of it, dashed.
  ferry: Color.accent.withOpacity(0.6),
  // A label's plate (city names, pushpin names, the callout): the window
  // colour with a faint outline, under foreground text — readable in both
  // themes. (A fixed white plate made dark mode's light text vanish.)
  plate: Color.window,
  plateBorder: Color.foreground.withOpacity(0.25),
  // Measuring (distance paths and radius circles).
  measure: Color.accent,
  // Annotations: a drawn line in the accent, a highlighter in translucent
  // amber (text is the foreground on the label plate, as other labels).
  note: Color.accent,
  highlighter: Color.warning.withOpacity(0.35),
  // The history disc (history-frame.ts has the widths and dashes).
  rail: Color.foreground.withOpacity(0.75),
  canal: Color.accent.withOpacity(0.7),
  steamboat: Color.accent.withOpacity(0.45),
  historyCounty: Color.foreground.withOpacity(0.35),
  interstateHistory: Color.danger,
  formerPlace: Color.foreground.withOpacity(0.6),
  // Compare's other year: the danger red, dashed over a window-coloured
  // casing, so it reads against the amber route and the blue roads alike.
  compare: Color.danger,
  // Changes along the route (the ribbon's tones): green on the newer map
  // only, red on the older only, the accent for a changed road.
  changeNew: Color.success,
  changeGone: Color.danger,
  changeEdit: Color.accent,
  // Park polygons on the Places disc (1996 Streets US_PARKS/PARKS).
  park: Color.success.withOpacity(0.18),
  parkBorder: Color.success.withOpacity(0.55),
};

/** The history layers' strokes, px: the map and the Layers panel's samples
 *  share them. */
export const HISTORY_STROKES = {
  rail: { width: 1.2 },
  canal: { width: 1.4, dash: [4, 3] },
  steamboat: { width: 2.5 },
  historyCounty: { width: 0.8 },
  interstateOpen: { width: 2.4 },
  interstateBuilding: { width: 2.4, dash: [6, 4] },
  /** A former place's dot radius. */
  formerPlace: { radius: 2.5 },
} as const;

/** A stop's colour by its place in the trip — the start green, the end
 *  red, those between amber — the one table the map's flags, the
 *  Directions letters (directions-model.ts stopColor) and the ribbon read. */
export const STOP_INKS: Readonly<Record<FlagTone, Color>> = {
  start: Color.success,
  mid: Color.warning,
  end: Color.danger,
};

/** State and country borders (a ring's outline). */
export const BORDER = Color.foreground.withOpacity(0.35);
/** A pushpin's flag. */
export const PIN_FLAG = Color.rgb(210, 59, 59);

/** Line widths the legend samples at (the map's widths vary with zoom; the
 *  samples keep their proportions: Interstates 1.5× highways). */
export const SAMPLE_WIDTH = { highway: 2, interstate: 3, ferry: 2, border: 1, river: 2, route: 3 };

/** The ferry dash, on/off pixels. */
export const FERRY_DASH = [5, 4];
