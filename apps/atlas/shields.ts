// Highway shields in text: the Interstate shield, the US-route badge and the
// state-route oval, each with its route number set inside — the toolkit's
// generic `badge` run over Atlas's own glyphs (img/icons/yore/shield-*.svg).
// A road with no number (or a kind that has no marker) is its name as text.
//
// The Interstate shield is the one filled glyph: tinted sign blue (a literal
// colour, as on the sign, lifted a little in dark mode so it still reads on
// a dark window) with a white number. The US and state markers are outlines
// in the text's own colour, numbered in it, so they follow the theme.
//
// The spoken name is what a screen reader says. RoadRef carries no state, so
// a state route is "State Route 1", never "CA 1".

import { Color } from "../../sdk/std/color.ts";
import { badge, type Run } from "../../sdk/gui/styled-text.ts";
import type { RoadRef } from "./itinerary.ts";
import { VARIANT_SPOKEN, type RouteVariant } from "./tiger/names.ts";

/** Sign blue: the Interstate shield's body. */
export const INTERSTATE_BLUE = Color.adaptive("#1d4f9c", "#3a6fc4");
/** The Interstate shield's number. */
export const SIGN_WHITE = Color.hex("#ffffff");

/** The glyph, number and spoken name a road's shield shows, or null for a
 *  road shown by its name. */
export function shieldSpec(road: RoadRef): { icon: string; label: string; spoken: string } | null {
  if (!road.number) return null;
  // "17 Alt" (a TIGER variant route) is read "17 Alternate", "1 Bus" "1 Business".
  const said = road.number.replace(
    / (\w+)$/,
    (_all, v: string) =>
      ` ${Object.hasOwn(VARIANT_SPOKEN, v) ? VARIANT_SPOKEN[v as RouteVariant] : v}`,
  );
  switch (road.kind) {
    case "I":
      return { icon: "shield-interstate", label: road.number, spoken: `Interstate ${said}` };
    case "US":
      return { icon: "shield-us", label: road.number, spoken: `US Route ${said}` };
    case "S":
      return { icon: "shield-state", label: road.number, spoken: `State Route ${said}` };
    default:
      return null;
  }
}

/** A road as styled text: its shield with the number inside, or its name. */
export function shieldRun(road: RoadRef): Run | string {
  const spec = shieldSpec(road);
  if (!spec) return road.name;
  if (road.kind === "I")
    return badge(spec.icon, spec.label, { spoken: spec.spoken, labelColor: SIGN_WHITE }).color(
      INTERSTATE_BLUE,
    );
  return badge(spec.icon, spec.label, { spoken: spec.spoken });
}

/** A road as plain text, as a sign would print it: "I-25", "US 6", "SR 1",
 *  or the road's name. */
export function roadLabel(road: RoadRef): string {
  if (!road.number) return road.name;
  switch (road.kind) {
    case "I":
      return `I-${road.number}`;
    case "US":
      return `US ${road.number}`;
    case "S":
      return `SR ${road.number}`;
    default:
      return road.name;
  }
}
