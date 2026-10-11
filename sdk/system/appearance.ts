// Appearance settings a program may read or change: the accent colour, the
// desktop effects (wobbly windows, genie, ambience and sounds), the opening
// and closing effects, snap-to-grid, a collaborator's cursor colour, and the pointer's
// position. Settings ▸ Appearance is the panel over the same calls; Wren's
// Appearance is generated from this file. Implementation lives under
// appearance/internal/ (and the snap preference under windows/internal/).

/**
 * The desktop's look: its accent colour, window effects and snap-to-grid.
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
 * System.print(Appearance.accentSwatches().count) //> 8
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
import { windowEffects } from "../platform/renderer/window-effects.ts";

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
export type { AccentId } from "./appearance/internal/accent-prefs.ts";
export { snapEnabled, setSnapEnabled } from "./windows/internal/window-snap-prefs.ts";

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
  return windowEffects().hostsEnabled();
}
