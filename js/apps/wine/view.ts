// Wine body views. Two decoration modes (see wine-worker-shell.ts + settings.ts):
//
//   native (default) — client-side decorations: the guest's own Win98
//     titlebar/border are the frame, in a chromeless pc window. The frame
//     widgets add NO border/background/padding (`bare: true`) so nothing
//     frames the guest, and the canvas fills edge-to-edge (the wl-csd class
//     strips the yore-window's own chrome — see wine-worker-shell.ts).
//   managed — the pc window IS the program's frame.
//
// The primary window stays HIDDEN while the interpreter compiles + the program
// boots; a standard progress dialog (index.ts, js/dialog.js `progressDialog`)
// narrates that phase ("Compiling x86 interpreter…" / "Loading PE…") with an
// indeterminate bar + Cancel. When the program's first window appears the
// driver signals adoption (onAdopted) — index.ts shows this window and the host
// becomes the guest window's canvas. Secondary guest windows get
// `buildGuestFrame` (no loading UI — they're already-running dialogs).

import { Window, Box, type WindowChrome } from "../../../sdk/gui/toolkit.ts";

export interface WineViewHandle {
  root: Window;
  /** Hand the content host element to the DOM driver. */
  withHost(fn: (el: unknown) => void): void;
}

export function buildWineView(chrome: WindowChrome, bare = false): WineViewHandle {
  const host = new Box().grow().relative().clip().minH(0);
  const root = new Window(chrome).flexCol().fill().relative().child(host);
  if (!bare) root.boxBorder().bg("var(--bg-window)");
  return { root, withHost: (fn) => host.hostEl(fn) };
}

export interface GuestFrameHandle {
  root: Window;
  withHost(fn: (el: unknown) => void): void;
}

export function buildGuestFrame(chrome: WindowChrome, bare = false): GuestFrameHandle {
  const host = new Box().grow().relative().clip().minH(0);
  const root = new Window(chrome).flexCol().fill().child(host);
  if (!bare) root.boxBorder().bg("var(--bg-window)");
  return { root, withHost: (fn) => host.hostEl(fn) };
}
