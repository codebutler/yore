// DOSBox body view — the toolkit chrome for the emulator window. Like Tux
// Racer, there is no toolbar or statusbar: the whole window is the emulator's
// <canvas> stage (with a boot/error overlay). So the view builds only a Window +
// one `.hostEl()` host Box (the black stage), handed to dosbox-window.ts (the
// DOM driver), which builds the canvas + overlays the js-dos engine expects and
// drives boot/reboot/mirror. Same `.hostEl()` seam as Cam / ClassiCube.

import { Window, Box, type WindowChrome } from "../../../sdk/gui/toolkit.ts";

export interface DosboxView {
  root: Window;
  /** Hand the stage host element to the DOM driver (dosbox-window.ts). */
  withHost(fn: (el: unknown) => void): void;
}

export function buildDosboxView(chrome: WindowChrome): DosboxView {
  const host = new Box().grow().minW(0).minH(0).relative().clip().bg("#000");
  const root = new Window(chrome).fill().bg("#000").child(host);
  return {
    root,
    withHost: (fn) => host.hostEl(fn),
  };
}
