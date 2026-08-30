// TIC-80 body view — the toolkit chrome for the fantasy-console window. There
// is no toolbar or statusbar: the whole window is the engine's <canvas> stage
// with a boot/error overlay. So the view builds only a Window + one host Box
// (the letterboxed stage), handed to tic80-window.ts (the engine driver),
// which builds the canvas + overlays the emscripten runtime expects and drives
// boot/reboot + the VFS-mirror lifecycle.

import { Window, Box, type WindowChrome } from "../../../sdk/gui/toolkit.ts";

export interface Tic80View {
  root: Window;
  /** Stage widget owned by the DOM driver (tic80-window.ts). */
  host: Box;
}

export function buildTic80View(chrome: WindowChrome): Tic80View {
  // #1a1c2c is TIC-80's default border color — the letterbox bands read as part
  // of the console. grow so window resize flows into it; minW/minH 0 so it can
  // shrink (aspectBody keeps the 256:144 frame ratio).
  const host = new Box().grow().minW(0).minH(0).relative().clip().bg("#1a1c2c");
  const root = new Window(chrome).fill().p(0).bg("#1a1c2c").child(host);
  return {
    root,
    host,
  };
}
