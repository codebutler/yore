// What a layer over the whole desktop holds, on one of its screens.
import type { DesktopRect } from "../../platform/desktop-area.ts";
import { followScreen } from "../../platform/screens.ts";
import type { Widget } from "./widgets/widget.ts";

/** Lays out what `layer` holds on the one screen it belongs to (`followScreen`),
 *  for as long as `layer` lasts. The layer itself still lies over every screen:
 *  it dims them all, and a press on any of them is a press on it. `size` hears
 *  how large the screen is. */
export function holdOnScreen(
  layer: Widget,
  at?: () => DesktopRect | null,
  size?: (screen: DesktopRect) => void,
): void {
  layer.own(
    followScreen((screen, { top, right, bottom, left }) => {
      layer.padT(top).padR(right).padB(bottom).padL(left);
      size?.(screen);
    }, at),
  );
}
