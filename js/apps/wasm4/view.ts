// WASM-4 body view — the toolkit chrome for the fantasy-console window. The
// body is one integrated, live DOM surface: a searchable 143-game catalog whose
// search + tiles drive the vendored <wasm4-app> Lit runtime that plays the
// selected cart. That whole launcher+player is an irreducible DOM host (the
// runtime mounts its own inner shadow root + wires window key listeners), so the
// view builds only a Window + one `.hostEl()` host Box and hands it to
// wasm4-window.ts (the DOM driver). Same `.hostEl()` seam as Cam / ClassiCube.

import { Window, Box, type WindowChrome } from "../../../sdk/gui/toolkit.ts";
import type { Host } from "../../../sdk/platform/dom.ts";

export interface Wasm4View {
  root: Window;
  /** Hand the stage host element to the DOM driver (wasm4-window.ts). */
  withHost(fn: (el: Host) => void): void;
}

export function buildWasm4View(chrome: WindowChrome): Wasm4View {
  const host = new Box().grow().minW(0).minH(0).relative().clip();
  const root = new Window(chrome).fill().bg("var(--bg-window)").child(host);
  return {
    root,
    withHost: (fn) => host.hostEl(fn),
  };
}
