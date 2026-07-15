// Executor body view — toolkit chrome for the Mac screen window. The whole
// body is the SDL <canvas> stage; the view builds only a Window + one
// `.hostEl()` host Box handed to executor-window.ts (the DOM driver), which
// owns the canvas and the engine lifecycle. Same `.hostEl()` seam as DOOM.

import { Window, Box, type WindowChrome } from "../../../sdk/gui/toolkit.ts";

export interface ExecutorView {
  root: Window;
  /** Hand the stage host element to the DOM driver (executor-window.ts). */
  withHost(fn: (el: unknown) => void): void;
}

export function buildExecutorView(chrome: WindowChrome): ExecutorView {
  const host = new Box().grow().minW(0).minH(0).relative().clip().bg("#000");
  const root = new Window(chrome).fill().bg("#000").child(host);
  return {
    root,
    withHost: (fn) => host.hostEl(fn),
  };
}
