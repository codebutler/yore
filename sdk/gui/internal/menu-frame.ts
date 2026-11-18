// The frame a menu level and a drop-down's open list are drawn in: one
// recipe, so the two popups cannot drift apart.

import { Color } from "../../std/color.ts";
import { Box } from "./widgets/box.ts";
import { accentColor } from "./widgets/widget.ts";

/** A popup's frame: a column with the accent border, the window fill, the
 *  menu's hard shadow and the UI face at 14px. */
export function menuFrame(): Box {
  return new Box()
    .flexCol()
    .boxBorder()
    .border(accentColor(0.55))
    .background(Color.window)
    .shadow(accentColor(0.2), 2, 2, 0)
    .font("'VT323', monospace")
    .size(14)
    .padY(2);
}
