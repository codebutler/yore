// Wine body view — minimal toolkit chrome: the guest-desktop host (filled by
// wine-window.ts with the 640×480 canvas) over a cb-statusbar narrating boot
// progress (compiling the interpreter, loading the PE, running). All engine
// DOM lives in the driver behind `.hostEl()`.

import { Window, Box, Label, StatusBar, type WindowChrome } from "../../../sdk/gui/toolkit.ts";

export interface WineViewHandle {
  root: Window;
  /** Hand the guest-desktop host element to the DOM driver. */
  withHost(fn: (el: unknown) => void): void;
  setStatus(msg: string): void;
}

export function buildWineView(chrome: WindowChrome): WineViewHandle {
  // Win98 teal behind the canvas while it boots — the guest paints over it.
  const host = new Box().grow().relative().clip().bg("#008080").minH(0);

  const status = new Label().text("Starting…");
  const statusbar = new StatusBar().child(status);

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
  };
}
