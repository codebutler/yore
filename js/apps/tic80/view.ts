// TIC-80 body view — the toolkit chrome for the fantasy-console window. There
// is no toolbar or statusbar: the whole window is the engine's <canvas> stage
// with a boot/error overlay. So the view builds only a Window + one `.hostEl()`
// host Box (the letterboxed stage), handed to tic80-window.ts (the DOM driver),
// which builds the canvas + overlays the emscripten runtime expects and drives
// boot/reboot + the VFS-mirror lifecycle. Same `.hostEl()` seam as Cam /
// ClassiCube / DOSBox.

import { Window, Box, type WindowChrome } from "../../../sdk/gui/toolkit.ts";
import type { Host } from "../../../sdk/platform/dom.ts";

export interface Tic80View {
  root: Window;
  /** Hand the stage host element to the DOM driver (tic80-window.ts). */
  withHost(fn: (el: Host) => void): void;
}

export function buildTic80View(chrome: WindowChrome): Tic80View {
  // #1a1c2c is TIC-80's default border color — the letterbox bands read as part
  // of the console. grow so window resize flows into it; minW/minH 0 so it can
  // shrink (aspectBody keeps the 256:144 frame ratio).
  const host = new Box().grow().minW(0).minH(0).relative().clip().bg("#1a1c2c");
  const root = new Window(chrome).fill().bg("#1a1c2c").child(host);
  return {
    root,
    withHost: (fn) => host.hostEl(fn),
  };
}
