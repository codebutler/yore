// Appearance settings a program may read or change: the accent colour, the
// window close effect, a collaborator's cursor colour, and the pointer's
// position. Implementation lives under appearance/internal/.

export { cursorColorForPubkey } from "./appearance/internal/cursor-colors.ts";
export { cursorPosition } from "./appearance/internal/cursor.ts";
export {
  closeEffect,
  fxEnabled,
  setCloseEffect,
  setFxEnabled,
} from "./appearance/internal/window-effects.ts";
export type { CloseEffect, FxName } from "./appearance/internal/window-effects.ts";
export { ACCENT_SWATCHES, accentId, setAccent } from "./appearance/internal/accent-prefs.ts";
export type { AccentId } from "./appearance/internal/accent-prefs.ts";
