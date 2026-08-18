// DOOM body view — the toolkit chrome for the emulator window. There is no
// toolbar or statusbar: the whole window is the SDL <canvas> stage, and the
// mode picker (Single Player / Multi Player / Host / Join / match list) overlays
// the canvas as a placeholder until the engine boots, then hides. So the view
// builds only a Window + one host Box (the black stage), handed to
// doom-window.ts, which builds the Widget picker around the engine-owned canvas
// and drives the netplay state machine + boot.

import { Window, Box, type WindowChrome } from "../../../sdk/gui/toolkit.ts";

export interface DoomView {
  root: Window;
  host: Box;
}

export function buildDoomView(chrome: WindowChrome): DoomView {
  const host = new Box().grow().minW(0).minH(0).relative().clip().bg("#000");
  const root = new Window(chrome).fill().bg("#000").child(host);
  return {
    root,
    host,
  };
}
