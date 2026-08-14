// DOSBox body view — the toolkit chrome for the emulator window. Like Tux
// Racer, there is no toolbar or statusbar: the whole window is the emulator's
// <canvas> stage (with a boot/error overlay). So the view builds only a Window +
// one `.hostEl()` host Box (the black stage), handed to dosbox-window.ts, which
// builds the canvas + overlays via `sdk/platform/engine-host.ts`'s `EngineHost`
// and drives boot/reboot/the sync-VFS servicer. Same `.hostEl()` seam as DOOM.

import { Window, Box, type WindowChrome } from "../../../sdk/gui/toolkit.ts";
import type { Host } from "../../../sdk/platform/dom.ts";

export interface DosboxView {
  root: Window;
  /** Hand the stage host element to the DOM driver (dosbox-window.ts). */
  withHost(fn: (el: Host) => void): void;
}

export function buildDosboxView(chrome: WindowChrome): DosboxView {
  const host = new Box().grow().minW(0).minH(0).relative().clip().bg("#000");
  const root = new Window(chrome).fill().bg("#000").child(host);
  return {
    root,
    withHost: (fn) => host.hostEl(fn),
  };
}
