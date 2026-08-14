// ScummVM body view — the toolkit chrome for the emulator window. There is no
// toolbar or statusbar: the whole window is the SDL <canvas> stage (with a
// loading/error overlay), and ScummVM's own launcher GUI renders inside the
// canvas. So the view builds only a Window + one `.hostEl()` host Box (the black
// stage), handed to scummvm-window.ts (the DOM driver), which builds the canvas
// + overlays the emscripten runtime expects and drives boot + resize. Same
// `.hostEl()` seam as Cam / ClassiCube / DOSBox.

import { Window, Box, type WindowChrome } from "../../../sdk/gui/toolkit.ts";
import type { Host } from "../../../sdk/platform/dom.ts";

export interface ScummvmView {
  root: Window;
  /** Hand the stage host element to the DOM driver (scummvm-window.ts). */
  withHost(fn: (el: Host) => void): void;
}

export function buildScummvmView(chrome: WindowChrome): ScummvmView {
  const host = new Box().grow().minW(0).minH(0).relative().clip().bg("#000");
  const root = new Window(chrome).fill().bg("#000").child(host);
  return {
    root,
    withHost: (fn) => host.hostEl(fn),
  };
}
