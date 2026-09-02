// DOOM body view — the toolkit chrome for the emulator window. There is no
// toolbar or statusbar: the whole window is the SDL <canvas> stage, and the
// mode picker (Single Player / Multi Player / Host / Join / match list) overlays
// the canvas as a placeholder until the engine boots, then hides. So the view
// builds only a retained Window + stage Box, handed to doom-window.ts, which
// composes the picker and retained EngineSurface.

import {
  RWindow as Window,
  RBox as Box,
  hexColor as hex,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";

export interface DoomView {
  root: Window;
  stage: Box;
}

function doomView(cx: ViewCx): DoomView {
  const stage = new Box().grow().minW(0).minH(0).relative().clip().bg(hex("#000"));
  const root = new Window(cx.chrome).fill().bg(hex("#000")).child(stage);
  return {
    root,
    stage,
  };
}

export function buildDoomView(chrome: WindowChrome): DoomView {
  return mountView(chrome, doomView);
}
