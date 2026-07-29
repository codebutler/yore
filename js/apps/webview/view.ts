// WebView body view — deliberately chromeless: the whole window body is ONE
// host Box handed to webview-window.ts (the DOM driver) via `.hostEl()`, which
// fills it with the engine's <canvas>. There is no address bar and no browser
// UI; this is a *widget* that renders content, not a browser. (Surf is the
// browser; it drives the in-world web through an iframe.)
//
// Chrome is a cb-statusbar reporting engine state plus an EmptyState overlay on
// the surface itself: booting the Gecko wasm takes a while and downloads a disc
// package on first run, so the window must say what it's doing. Until the engine
// paints its first frame the canvas is blank, and an unexplained empty surface
// reads as a broken window — the overlay carries the same message at a legible
// size, and hides once real content is on screen.

import {
  Window,
  Box,
  Label,
  EmptyState,
  StatusBar,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { signal, computed } from "../../../sdk/gui/reactive.ts";

export interface WebViewHandle {
  root: Window;
  /** Hand the body host element to the DOM driver. */
  withHost(fn: (el: unknown) => void): void;
  setStatus(msg: string): void;
  /** Message shown over the (still blank) engine surface; null once it paints. */
  setOverlay(msg: string | null): void;
}

export function buildWebView(chrome: WindowChrome): WebViewHandle {
  // The engine surface. `relative` so both the overlay and the popup canvas
  // gecko.js positions absolutely anchor to this box; minH(0) so it can shrink
  // inside the flex col. The backdrop is a THEME TOKEN, not black: a blank HTML
  // surface should read as an empty document, and the engine paints over the
  // whole box anyway once it's live, so this colour is only ever the pre-paint
  // backdrop.
  const host = new Box().grow().relative().clip().bg("var(--bg-input)").minH(0);

  // null = the engine has painted, so get out of the way.
  const overlayMsg = signal<string | null>("Starting…");
  const overlay = new EmptyState(undefined, { overlay: true })
    .bindText(computed(() => overlayMsg.get() ?? ""))
    .bindVisible(computed(() => overlayMsg.get() !== null));
  host.child(overlay);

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
    setOverlay: (msg) => overlayMsg.set(msg),
  };
}
