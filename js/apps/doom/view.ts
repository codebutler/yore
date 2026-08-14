// DOOM body view — the toolkit chrome for the emulator window. There is no
// toolbar or statusbar: the whole window is the SDL <canvas> stage, and the
// mode picker (Single Player / Multi Player / Host / Join / match list) overlays
// the canvas as a placeholder until the engine boots, then hides. So the view
// builds only a Window + one `.hostEl()` host Box (the black stage), handed to
// doom-window.ts (the DOM driver), which builds the canvas + the picker overlay
// and drives the netplay state machine + boot. Same `.hostEl()` seam as Cam /
// ClassiCube / DOSBox.

import { Window, Box, type WindowChrome } from "../../../sdk/gui/toolkit.ts";
import type { Host } from "../../../sdk/platform/dom.ts";

export interface DoomView {
  root: Window;
  /** Hand the stage host element to the DOM driver (doom-window.ts). */
  withHost(fn: (el: Host) => void): void;
}

export function buildDoomView(chrome: WindowChrome): DoomView {
  const host = new Box().grow().minW(0).minH(0).relative().clip().bg("#000");
  const root = new Window(chrome).fill().bg("#000").child(host);
  return {
    root,
    withHost: (fn) => host.hostEl(fn),
  };
}
