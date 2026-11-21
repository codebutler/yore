// DOOM body view — the toolkit window for the emulator window. There is no
// toolbar or statusbar: the whole window is the SDL <canvas> stage, and the
// mode picker (Single Player / Multi Player / Host / Join / match list) overlays
// the canvas as a placeholder until the engine boots, then hides. So the view
// builds only a retained Window + stage Box, handed to doom-window.ts, which
// composes the picker and retained EngineSurface.

import { Box, hexColor as hex, type Window } from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";

export interface DoomView {
  root: Window;
  stage: Box;
}

function doomView(cx: ViewCx): DoomView {
  const stage = new Box().grow().minW(0).minH(0).relative().clip().background(hex("#000"));
  const root = cx.window;
  root.fill().background(hex("#000")).child(stage);
  return {
    root,
    stage,
  };
}

export function buildDoomView(window: Window): DoomView {
  return mountView(window, doomView).handle;
}
