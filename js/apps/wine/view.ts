// Wine body views. In managed mode (see wine-window.ts) the pc window IS the
// program's frame: the primary view starts as a small boot panel (host box +
// statusbar narrating compile/PE-load progress) and, once the program's first
// window appears, the driver drops the statusbar and the host becomes the
// window's content canvas. Secondary guest windows (dialogs, extra top-level
// windows) get the minimal `buildGuestFrame` — just a host box, pc chrome is
// the frame.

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

export function buildWineView(chrome: WindowChrome): WineViewHandle {
  const host = new Box().grow().relative().clip().minH(0);

  const status = new Label().text("Starting…");
  const statusVisible = signal(true);
  const statusbar = new StatusBar().child(status).bindVisible(statusVisible);

  const root = new Window(chrome)
    .flexCol()
    .boxBorder()
    .fill()
    .bg("var(--bg-window)")
    .child(host)
    .child(statusbar);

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

export function buildGuestFrame(chrome: WindowChrome): GuestFrameHandle {
  const host = new Box().grow().relative().clip().minH(0);
  const root = new Window(chrome).flexCol().boxBorder().fill().bg("var(--bg-window)").child(host);
  return { root, withHost: (fn) => host.hostEl(fn) };
}
