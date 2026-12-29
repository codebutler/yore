// Where the taskbar's screen, the primary one, is in the desktop.
import { primaryScreen, screens } from "../../sdk/platform/screens.ts";
import { viewport } from "../../sdk/platform/viewport.ts";

/** How far the primary screen is from each side of the desktop, and its size
 *  where the desktop is larger. */
export interface ScreenInset {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
  readonly width: number | null;
  readonly height: number | null;
}

export const NO_INSET: ScreenInset = {
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  width: null,
  height: null,
};

export function primaryInset(): ScreenInset {
  if (screens().length < 2) return NO_INSET;
  const { left, top, width, height } = primaryScreen();
  const all = viewport();
  return {
    top,
    right: all.width - left - width,
    bottom: all.height - top - height,
    left,
    width,
    height,
  };
}
