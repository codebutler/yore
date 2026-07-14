// Wine body views. Two decoration modes (see wine-window.ts + settings.ts):
//
//   native (default) — client-side decorations: the guest's own Win98
//     titlebar/border are the frame, in a chromeless pc window. The frame
//     widgets add NO border/background/padding (`bare: true`) so nothing
//     frames the guest, and the canvas fills edge-to-edge (the wl-csd class
//     strips the cb-window's own chrome — see wine-window.ts).
//   managed — the pc window IS the program's frame.
//
// The primary window opens as a small **loading dialog** — a centered spinner
// over the status line ("Compiling x86 interpreter…" / "Loading PE…") — while
// the interpreter compiles + the program boots. When the program's first
// window appears the driver hides the loading overlay (setStatusVisible(false))
// and the host becomes the guest window's canvas. Secondary guest windows get
// `buildGuestFrame` (no loading UI — they're already-running dialogs).

import {
  Window,
  Box,
  Label,
  Throbber,
  signal,
  fg,
  accent,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";

export interface WineViewHandle {
  root: Window;
  /** Hand the content host element to the DOM driver. */
  withHost(fn: (el: unknown) => void): void;
  setStatus(msg: string): void;
  /** Adoption (a guest window appeared) hides the loading overlay. */
  setStatusVisible(visible: boolean): void;
}

export function buildWineView(chrome: WindowChrome, bare = false): WineViewHandle {
  const host = new Box().grow().relative().clip().minH(0);

  // A centered loading dialog: spinner over a status line, filling the window
  // until the guest paints. It's an absolute overlay so hiding it (on adoption)
  // reveals the canvas underneath with no reflow.
  const status = new Label().text("Starting…").size(14).color(fg(0.7));
  const loading = signal(true);
  const overlay = new Box()
    .absolute()
    .inset(0)
    .flexCol()
    .justify("center")
    .items("center")
    .gap(14)
    .bg("var(--bg-window)")
    .child(new Throbber("px-reload").bindLoading(loading).color(accent(0.8)))
    .child(status)
    .bindVisible(loading);

  const root = new Window(chrome).flexCol().fill().relative().child(host).child(overlay);
  if (!bare) root.boxBorder().bg("var(--bg-window)");

  return {
    root,
    withHost: (fn) => host.hostEl(fn),
    setStatus: (msg) => status.text(msg),
    setStatusVisible: (v) => loading.set(v),
  };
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
