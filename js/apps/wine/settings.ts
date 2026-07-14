// Wine decoration mode — how a guest window is framed on the pc desktop.
// Mirrors the two modes a real Wayland desktop (and pc's own Greenfield
// compositor) negotiates per client:
//
//   "managed" — pc is the window manager: pc's titlebar is the frame, the
//               guest's own Win98 caption/border are never drawn. (Real
//               Wine's default under X11/macOS.)
//   "native"  — client-side decorations: the guest's Win98 titlebar/border
//               ARE the frame, mounted in a chromeless (no-titlebar, wl-csd)
//               pc window with no pc frame at all. (Like pc's CSD Wayland
//               clients, and Wine's per-window virtual desktop.)
//
// Persisted in localStorage so it's a user preference, not a rebuild. Kept
// DOM-free (localStorage only) so the module stays bun-importable.

export type WineDecorations = "managed" | "native";

const KEY = "cb.wine.decorations";
const DEFAULT: WineDecorations = "managed";

export function wineDecorations(): WineDecorations {
  const ls = (globalThis as { localStorage?: { getItem(k: string): string | null } }).localStorage;
  try {
    return ls?.getItem(KEY) === "native" ? "native" : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

export function setWineDecorations(mode: WineDecorations): void {
  const ls = (globalThis as { localStorage?: { setItem(k: string, v: string): void } })
    .localStorage;
  try {
    ls?.setItem(KEY, mode);
  } catch {
    /* private mode / disabled storage — falls back to default next read */
  }
}
