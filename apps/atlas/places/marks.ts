// The points of interest's map marks: one small shape per kind, in theme
// inks, drawn by the map worker and — the same function — by the Layers
// panel's legend samples, so a sample can never drift from the mark it
// stands for. Pure painter code (loads in a worker and on the page).

import { Paint, Path, type Painter } from "../../../sdk/gui/drawing.ts";
import { Color } from "../../../sdk/std/color.ts";
import type { PoiKind } from "./format.ts";

/** Each kind's ink and shape: a park a green disc, a rest area a blue
 *  square, an airport a dark plane, a campground an amber tent, a historic
 *  site a red diamond. */
export const POI_MARKS: Readonly<Record<PoiKind, { ink: Color; label: string }>> = {
  parks: { ink: Color.success, label: "Parks" },
  restAreas: { ink: Color.accent, label: "Rest areas" },
  airports: { ink: Color.foreground, label: "Airports" },
  campgrounds: { ink: Color.warning, label: "Campgrounds" },
  historic: { ink: Color.danger, label: "Historic sites" },
};

/** A mark's half size, px. */
export const POI_R = 3.5;

/** Draws a kind's mark centred on (x, y), on a 1.5 px halo of the label plate. */
export function drawPoiMark(p: Painter, kind: PoiKind, x: number, y: number): void {
  const ink = new Paint().color(POI_MARKS[kind].ink);
  const halo = new Paint().color(Color.window);
  const r = POI_R;
  switch (kind) {
    case "parks":
      p.drawCircle(x, y, r + 1.5, halo);
      p.drawCircle(x, y, r, ink);
      break;
    case "restAreas":
      p.drawRect(x - r - 1.5, y - r - 1.5, 2 * r + 3, 2 * r + 3, halo);
      p.drawRect(x - r, y - r, 2 * r, 2 * r, ink);
      break;
    case "campgrounds": {
      const tent = (g: number) =>
        new Path()
          .moveTo(x, y - r - g)
          .lineTo(x + r + g, y + r + g * 0.6)
          .lineTo(x - r - g, y + r + g * 0.6)
          .close();
      p.drawPath(tent(1.8), halo);
      p.drawPath(tent(0), ink);
      break;
    }
    case "historic": {
      const diamond = (g: number) =>
        new Path()
          .moveTo(x, y - r - g)
          .lineTo(x + r + g, y)
          .lineTo(x, y + r + g)
          .lineTo(x - r - g, y)
          .close();
      p.drawPath(diamond(1.8), halo);
      p.drawPath(diamond(0), ink);
      break;
    }
    case "airports":
      // A plane seen from above: a fuselage and swept wings and tail.
      p.drawCircle(x, y, r + 2, halo);
      p.drawLine(x, y - r, x, y + r, new Paint().stroke(1.6).color(POI_MARKS.airports.ink));
      p.drawPath(
        new Path()
          .moveTo(x - r, y + 0.5)
          .lineTo(x, y - 1.5)
          .lineTo(x + r, y + 0.5)
          .lineTo(x + r, y + 1.5)
          .lineTo(x, y + 0.5)
          .lineTo(x - r, y + 1.5)
          .close(),
        ink,
      );
      p.drawLine(
        x - 2,
        y + r - 0.5,
        x + 2,
        y + r - 0.5,
        new Paint().stroke(1.4).color(POI_MARKS.airports.ink),
      );
      break;
  }
}
