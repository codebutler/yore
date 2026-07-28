// WebView body view — deliberately chromeless: the whole window body is ONE
// host Box handed to webview-window.ts (the DOM driver) via `.hostEl()`, which
// fills it with the engine's <canvas>. There is no address bar and no browser
// UI; this is a *widget* that renders content, not a browser. (Surf is the
// browser; it drives the in-world web through an iframe.)
//
// The only chrome is a cb-statusbar reporting engine state — booting the Gecko
// wasm takes a while and downloads a disc package on first run, so silence
// would read as a hang.

import { Window, Box, Label, StatusBar, type WindowChrome } from "../../../sdk/gui/toolkit.ts";

export interface WebViewHandle {
  root: Window;
  /** Hand the body host element to the DOM driver. */
  withHost(fn: (el: unknown) => void): void;
  setStatus(msg: string): void;
}

export function buildWebView(chrome: WindowChrome): WebViewHandle {
  // The engine surface. `relative` so the driver's popup overlay (absolutely
  // positioned by gecko.js) anchors to this box; black so the pre-boot window
  // doesn't flash white; minH(0) so it can actually shrink inside the flex col.
  const host = new Box().grow().relative().clip().bg("#000").minH(0);

  const status = new Label().text("Idle");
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
