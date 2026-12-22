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

import { readLocalStorage, writeLocalStorage } from "../../sdk/system/prefs/storage.ts";

export type WineDecorations = "managed" | "native";

const KEY = "yore.berrrywine.decorations";
// The app was "Wine" until it took upstream's name; a choice saved under the
// old key still counts until the next write.
const LEGACY_KEY = "yore.wine.decorations";
const DEFAULT: WineDecorations = "native";

export function wineDecorations(): WineDecorations {
  return (readLocalStorage(KEY) ?? readLocalStorage(LEGACY_KEY)) === "managed"
    ? "managed"
    : DEFAULT;
}

export function setWineDecorations(mode: WineDecorations): void {
  writeLocalStorage(KEY, mode);
}

// ── Cursor-pipeline debug logging ───────────────────────────────────────────
// localStorage["yore.berrrywine.cursorDebug"] = "1" → both drivers narrate the whole
// cursor path to the console ([wine-cursor] lines): per-move hit-test codes,
// guest post-queue depth, every set_cursor from the guest, transition resets,
// and post drops. For diagnosing "the cursor didn't change" reports.

export function wineCursorDebug(): boolean {
  return readLocalStorage("yore.berrrywine.cursorDebug") === "1";
}

// localStorage["yore.berrrywine.keyDebug"] = "1" → [wine-keys] lines from the
// guest worker for every key the renderer routes: which WASM instance owns the
// keyboard, each instance's focus HWND, the foreground and modal windows, the
// EDIT the renderer would type into, and whether the key was queued instead.
// For "I typed and nothing appeared".
export function wineKeyDebug(): boolean {
  return readLocalStorage("yore.berrrywine.keyDebug") === "1";
}

// localStorage["yore.berrrywine.perfDebug"] = "1" → a [wine-perf] line every
// two seconds from the guest worker: guest blocks run per second and the share
// of slices that hit their deadline. The emulator's speed on a host, for
// comparing one (an iOS executable interprets the JavaScript around the
// engine) with another.
export function winePerfDebug(): boolean {
  return readLocalStorage("yore.berrrywine.perfDebug") === "1";
}

// localStorage["yore.berrrywine.userTrace"] = "1" (or a category mask) → narrate a
// press from the renderer's routing decision ([wine-input] lines: which
// window, which branch, which hit code) through USER inside the engine
// ([user-trace] lines: non-client presses, system commands and icons set = 1,
// menus = 2, every window-icon lookup = 4, a canary on the class-slot table
// past the paint scratch ring = 8).
// For "I clicked it and nothing happened": the two halves meet where the
// renderer hands the press to WAT.
export function wineUserTrace(): number {
  const raw = readLocalStorage("yore.berrrywine.userTrace");
  if (!raw || raw === "0") return 0;
  if (raw === "1") return 0xffffffff;
  const mask = Number(raw);
  return Number.isFinite(mask) ? mask >>> 0 : 0xffffffff;
}

// localStorage["yore.berrrywine.focusDebug"] = "1" → narrate host-focus edges
// ([wine-focus] lines) when the Wine group loses/gains Yore activation.
export function wineFocusDebug(): boolean {
  return readLocalStorage("yore.berrrywine.focusDebug") === "1";
}
