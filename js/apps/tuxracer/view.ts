// Tux Racer body view — the toolkit chrome for the racer window. There is no
// toolbar or statusbar: the whole window is the engine's WebGL stage. So the
// view builds only a Window + one `.hostEl()` host Box (the black stage), and
// hands that host to tuxracer-window.ts (the DOM driver), which builds the game
// canvases + HUD DOM the vendored engine expects and boots it. Same `.hostEl()`
// seam as ClassiCube / Cam: the host element is an opaque `Host` here.

import { Window, Box, type WindowChrome } from "../../../sdk/gui/toolkit.ts";
import type { Host } from "../../../sdk/platform/dom.ts";

export interface TuxRacerView {
  root: Window;
  /** Hand the stage host element to the DOM driver (tuxracer-window.ts). */
  withHost(fn: (el: Host) => void): void;
}

export function buildTuxRacerView(chrome: WindowChrome): TuxRacerView {
  // The engine stage: relative + black, filled by the driver's game DOM. grow
  // so window resize flows into it; minW/minH 0 so it can shrink.
  const host = new Box().grow().minW(0).minH(0).relative().clip().bg("#000");

  const root = new Window(chrome).fill().bg("#000").child(host);

  return {
    root,
    withHost: (fn) => host.hostEl(fn),
  };
}
