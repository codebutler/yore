// ScummVM body view — the toolkit window for the emulator window. There is no
// toolbar or statusbar: the whole window is the retained Canvas stage (with a
// loading/error overlay), and ScummVM's own launcher GUI renders inside the
// canvas. The view builds only a retained Window + one host Box (the black
// stage), handed to scummvm-window.ts, which composes the canvas + overlays and
// drives boot + resize.

import { Box, hexColor as hex, type Window } from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";

export interface ScummvmView {
  root: Window;
  /** Retained stage-composition host owned by scummvm-window.ts. */
  host: Box;
}

function scummvmView(cx: ViewCx): ScummvmView {
  const host = new Box().grow().minW(0).minH(0).relative().clip().background(hex("#000"));
  const root = cx.window;
  root.fill().p(0).background(hex("#000")).child(host);
  return {
    root,
    host,
  };
}

export function buildScummvmView(window: Window): ScummvmView {
  return mountView(window, scummvmView).handle;
}
