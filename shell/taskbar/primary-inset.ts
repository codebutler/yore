// Where the taskbar's screen, the primary one, is in the desktop.
import { insetOf, primaryScreen, screens, type ScreenInset } from "../../sdk/platform/screens.ts";

/** How far the primary screen is from each side of the desktop, and its size
 *  where the desktop is larger. */
export interface PrimaryInset extends ScreenInset {
  readonly width: number | null;
  readonly height: number | null;
}

export const NO_INSET: PrimaryInset = {
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  width: null,
  height: null,
};

export function primaryInset(): PrimaryInset {
  if (screens().length < 2) return NO_INSET;
  const screen = primaryScreen();
  return { ...insetOf(screen), width: screen.width, height: screen.height };
}
