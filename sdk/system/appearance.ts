// Appearance settings a program may read or change: the accent colour, the
// desktop effects (wobbly windows, genie and UI sounds), the opening
// and closing effects, snap-to-grid, the desktop picture, a collaborator's cursor colour, and the pointer's
// position. Settings ▸ Appearance is the panel over the same calls; Wren's
// Appearance is generated from this file. Implementation lives under
// appearance/internal/ (and the snap preference under windows/internal/).

/**
 * The desktop's look: its accent colour, window effects, snap-to-grid and desktop picture.
 *
 * Every change applies at once, to every window, and is remembered. These
 * settings are the user's own taste, so a program may change them without
 * asking (Settings ▸ Appearance shows the same ones). The Compiz-era effects
 * (wobbly windows, genie minimize, the close dissolves) run only where the
 * browser can draw windows as textures (`effectsAvailable`); elsewhere the
 * settings are kept but nothing plays.
 *
 * @example
 * ```wren
 * import "system/appearance" for Appearance
 * Appearance.setAccent("green")
 * System.print(Appearance.accentId()) //> green
 * System.print(Appearance.accentSwatches().count) //> 9
 * ```
 *
 * @example
 * ```ts
 * import { setAccent, setFxEnabled } from "../../sdk/system/appearance.ts";
 * setAccent("purple");
 * setFxEnabled("wobbly", true);
 * ```
 *
 * @wren-service
 */

import { ACCENT_SWATCHES, type AccentId } from "./appearance/internal/accent-prefs.ts";
import {
  CLOSE_EFFECTS,
  OPEN_EFFECTS,
  type CloseEffect,
  type OpenEffect,
} from "./appearance/internal/window-effects.ts";
import { windowEffectsAvailable } from "../platform/renderer/window-effects.ts";
import {
  desktopPictureProp,
  setDarkDesktopPicture as showDarkDesktopPicture,
  setDesktopPicture as showDesktopPicture,
  type DesktopPictureFit,
} from "./appearance/internal/desktop-picture.ts";
import { checkMayOpen } from "./files/internal/files-binding.ts";
import { BUNDLED_PICTURES, bundledPicturePath } from "./appearance/internal/bundled-pictures.ts";

export { cursorColorForPubkey } from "./appearance/internal/cursor-colors.ts";
export { cursorPosition, type CursorPosition } from "./appearance/internal/cursor.ts";
export {
  closeEffect,
  openEffect,
  fxEnabled,
  setCloseEffect,
  setOpenEffect,
  setFxEnabled,
} from "./appearance/internal/window-effects.ts";
export type { CloseEffect, OpenEffect, FxName } from "./appearance/internal/window-effects.ts";
export { accentId, setAccent } from "./appearance/internal/accent-prefs.ts";
export { textCaretStyle, setTextCaretStyle } from "./appearance/internal/text-caret-prefs.ts";
export type { TextCaretStyle } from "./appearance/internal/text-caret-prefs.ts";
export {
  colorSchemeChoice,
  setColorSchemeChoice,
} from "./appearance/internal/color-scheme-prefs.ts";
export type { ColorSchemeChoice } from "./appearance/internal/color-scheme-prefs.ts";
export type { AccentId } from "./appearance/internal/accent-prefs.ts";
export { snapEnabled, setSnapEnabled } from "./windows/internal/window-snap-prefs.ts";
export {
  clearDarkDesktopPicture,
  clearDesktopPicture,
  setDesktopPictureFit,
} from "./appearance/internal/desktop-picture.ts";
export type { DesktopPicture, DesktopPictureFit } from "./appearance/internal/desktop-picture.ts";

/**
 * The picture covering the desktop, or null when the desktop shows its blueprint grid.
 *
 * Its `dark` picture, when it has one, shows instead while the desktop is in
 * dark mode. Desktop toys draw over it, and a see-through toy shows it.
 */
export const desktopPicture = desktopPictureProp;

/**
 * Covers the desktop with the picture file at `path`, fitted as `fit` (else as the last picture was).
 *
 * A dark-mode picture already set stays. The desktop reads the file, so a
 * program that may not open it itself cannot set it either.
 */
export async function setDesktopPicture(path: string, fit?: DesktopPictureFit): Promise<void> {
  if (path) await checkMayOpen(path);
  showDesktopPicture(path, fit);
}

/**
 * Shows the picture file at `path` on the desktop while the desktop is in dark mode.
 *
 * With no picture set yet, it becomes the picture for both modes. The desktop
 * reads the file, so a program that may not open it itself cannot set it either.
 */
export async function setDarkDesktopPicture(path: string): Promise<void> {
  if (path) await checkMayOpen(path);
  showDarkDesktopPicture(path);
}

/** A picture that ships with the desktop, under `/System/Pictures`. */
export interface DesktopPictureChoice {
  /** Its path, what `setDesktopPicture` takes. */
  readonly path: string;
  /** Its name, as the Appearance panel shows it. */
  readonly label: string;
  /** Who made it, and when. */
  readonly credit: string;
}

/** The pictures that ship with the desktop, in the Appearance panel's order. */
export function desktopPictures(): DesktopPictureChoice[] {
  return BUNDLED_PICTURES.map((picture) => ({
    path: bundledPicturePath(picture),
    label: picture.name.replace(/\.[^.]+$/, ""),
    credit: picture.credit,
  }));
}

/** One accent colour the desktop offers. */
export interface AccentSwatch {
  /** Its id, what `setAccent` takes. */
  readonly id: AccentId;
  /** Its name, as the Appearance panel shows it. */
  readonly label: string;
  /** Its picker colour as `#rrggbb` (the live theme derives its own shades from the id). */
  readonly color: string;
}

const hex = (n: number) => n.toString(16).padStart(2, "0");

/** The accent colours the desktop offers, in the Appearance panel's order. */
export function accentSwatches(): AccentSwatch[] {
  return ACCENT_SWATCHES.map(({ id, label, rgb }) => ({
    id,
    label,
    color: "#" + rgb.map(hex).join(""),
  }));
}

/** The close effects a window can play (`fade` is the plain close). */
export function closeEffects(): CloseEffect[] {
  return [...CLOSE_EFFECTS];
}

/** The effects a window can play as it opens. */
export function openEffects(): OpenEffect[] {
  return [...OPEN_EFFECTS];
}

/** Whether the window effects can play on this desktop (they need windows drawn as textures). */
export function effectsAvailable(): boolean {
  return windowEffectsAvailable();
}
