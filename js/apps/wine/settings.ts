// Wine decoration mode — how a guest window is framed on the Yore desktop.
// Mirrors the two modes a real Wayland desktop (and Yore's own Greenfield
// compositor) negotiates per client:
//
//   "native"  — (default) client-side decorations: the guest's Win98
//               titlebar/border ARE the frame, mounted in a chromeless
//               (no-titlebar, wl-csd) Yore window with no Yore frame at all. Like
//               Yore's CSD Wayland clients — the authentic Win98 look.
//   "managed" — Yore is the window manager: Yore's titlebar is the frame, the
//               guest's own Win98 caption/border are never drawn. (Real
//               Wine's default under X11/macOS.)
//
// Persisted as a user preference through the platform storage capability.

import { readLocalStorage, writeLocalStorage } from "../../../sdk/platform/storage.ts";

export type WineDecorations = "managed" | "native";

const KEY = "yore.wine.decorations";
const DEFAULT: WineDecorations = "native";

export function wineDecorations(): WineDecorations {
  return readLocalStorage(KEY) === "managed" ? "managed" : DEFAULT;
}

export function setWineDecorations(mode: WineDecorations): void {
  writeLocalStorage(KEY, mode);
}

// ── Cursor-pipeline debug logging ───────────────────────────────────────────
// localStorage["yore.wine.cursorDebug"] = "1" → both drivers narrate the whole
// cursor path to the console ([wine-cursor] lines): per-move hit-test codes,
// guest post-queue depth, every set_cursor from the guest, transition resets,
// and post drops. For diagnosing "the cursor didn't change" reports.

export function wineCursorDebug(): boolean {
  return readLocalStorage("yore.wine.cursorDebug") === "1";
}

// localStorage["yore.wine.focusDebug"] = "1" → narrate host-focus edges
// ([wine-focus] lines) when the Wine group loses/gains Yore activation.
export function wineFocusDebug(): boolean {
  return readLocalStorage("yore.wine.focusDebug") === "1";
}
