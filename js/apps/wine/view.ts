// Wine body views. Two decoration modes (see wine-window.ts + settings.ts):
//
//   managed — the pc window IS the program's frame. The primary view starts
//     as a small boot panel (host box + statusbar narrating compile/PE-load
//     progress); once the program's first window appears the driver drops the
//     statusbar and the host becomes the window's content canvas. Secondary
//     guest windows get `buildGuestFrame` — a host box in a bordered pc window.
//   native — client-side decorations: the guest's own Win98 titlebar/border
//     are the frame, in a chromeless pc window. The frame widgets add NO
//     border/background/padding (`bare: true`) so nothing frames the guest,
//     and the canvas fills edge-to-edge (the wl-csd class strips the
//     cb-window's own chrome — see wine-window.ts).

import {
  Window,
  Box,
  Label,
  StatusBar,
  signal,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";

export interface WineViewHandle {
  root: Window;
  /** Hand the content host element to the DOM driver. */
  withHost(fn: (el: unknown) => void): void;
  setStatus(msg: string): void;
  /** Managed-mode adoption hides the boot statusbar. */
  setStatusVisible(visible: boolean): void;
}

export function buildWineView(chrome: WindowChrome, bare = false): WineViewHandle {
  const host = new Box().grow().relative().clip().minH(0);

  const status = new Label().text("Starting…");
  const statusVisible = signal(true);
  const statusbar = new StatusBar().child(status).bindVisible(statusVisible);

  const root = new Window(chrome).flexCol().fill().child(host).child(statusbar);
  if (!bare) root.boxBorder().bg("var(--bg-window)");

  return {
    root,
    withHost: (fn) => host.hostEl(fn),
    setStatus: (msg) => status.text(msg),
    setStatusVisible: (v) => statusVisible.set(v),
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
