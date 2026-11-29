// The Businesses disc's map marks: a small square per business, coloured by
// its category in theme inks, drawn by the map worker and — the same
// function — by the Layers panel's legend sample. Pure painter code (loads in
// a worker and on the page).

import { Paint, type Painter } from "../../../sdk/gui/drawing.ts";
import { Color } from "../../../sdk/std/color.ts";
import { BUSINESS_CATEGORIES } from "./format.ts";

/** Each category's ink, by id: food red, shops amber, money purple, and so on; "other" a grey. */
const INK: Readonly<Record<string, Color>> = {
  food: Color.danger,
  grocery: Color.success,
  auto: Color.warning,
  lodging: Color.share,
  health: Color.danger.withOpacity(0.6),
  shops: Color.warning.withOpacity(0.7),
  money: Color.share.withOpacity(0.7),
  fun: Color.accent,
  church: Color.foreground.withOpacity(0.8),
  civic: Color.accent.withOpacity(0.7),
  services: Color.success.withOpacity(0.7),
  trades: Color.foreground.withOpacity(0.55),
  industry: Color.foreground.withOpacity(0.45),
  other: Color.foreground.withOpacity(0.35),
};

/** A category's ink by index (BUSINESS_CATEGORIES). */
export function bizInk(cat: number): Color {
  return INK[BUSINESS_CATEGORIES[cat]?.id ?? "other"] ?? Color.foreground;
}

/** A mark's half size, px. */
export const BIZ_R = 2;

/** Draws a business's mark centred on (x, y), on a 1 px halo of the window colour. */
export function drawBizMark(p: Painter, cat: number, x: number, y: number): void {
  const r = BIZ_R;
  p.drawRect(x - r - 1, y - r - 1, 2 * r + 2, 2 * r + 2, new Paint().color(Color.window));
  p.drawRect(x - r, y - r, 2 * r, 2 * r, new Paint().color(bizInk(cat)));
}
