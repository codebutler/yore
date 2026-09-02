// ScummVM body view — the toolkit chrome for the emulator window. There is no
// toolbar or statusbar: the whole window is the retained Canvas stage (with a
// loading/error overlay), and ScummVM's own launcher GUI renders inside the
// canvas. The view builds only a retained Window + one host Box (the black
// stage), handed to scummvm-window.ts, which composes the canvas + overlays and
// drives boot + resize.

import {
  RWindow as Window,
  RBox as Box,
  hexColor as hex,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";

export interface ScummvmView {
  root: Window;
  /** Retained stage-composition host owned by scummvm-window.ts. */
  host: Box;
}

function scummvmView(cx: ViewCx): ScummvmView {
  const host = new Box().grow().minW(0).minH(0).relative().clip().bg(hex("#000"));
  const root = new Window(cx.chrome).fill().p(0).bg(hex("#000")).child(host);
  return {
    root,
    host,
  };
}

export function buildScummvmView(chrome: WindowChrome): ScummvmView {
  return mountView(chrome, scummvmView);
}
