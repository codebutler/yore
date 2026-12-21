// The frame a menu level and a drop-down's open list are drawn in: one
// recipe, so the two popups cannot drift apart.

import { Color } from "../../std/color.ts";
import { Box } from "./widgets/box.ts";
import { accentColor } from "./widgets/widget.ts";

export interface MenuFrameOptions {
  /** Clamp card width to stay inside narrow viewports. */
  readonly maxWidth?: number;
  /** Enlarge typography slightly for touch / mobile menus. */
  readonly touch?: boolean;
}

/** A popup's frame: a column with the accent border, the window fill, the
 *  menu's hard shadow and the UI face at 14px (16px on touch). */
export function menuFrame(opts?: MenuFrameOptions): Box {
  const frame = new Box()
    .flexCol()
    .boxBorder()
    .border(accentColor(0.55))
    .background(Color.window)
    .shadow(accentColor(0.2), 2, 2, 0)
    .font("'VT323', monospace")
    .size(opts?.touch ? 16 : 14)
    .padY(2);
  if (opts?.maxWidth !== undefined) frame.maxW(opts.maxWidth);
  return frame;
}
