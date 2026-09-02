// TIC-80 body view — the toolkit chrome for the fantasy-console window. There
// is no toolbar or statusbar: the whole window is the engine's <canvas> stage
// with a boot/error overlay. The view builds one retained Window + host Box;
// tic80-window.ts composes the retained Canvas and overlays into that host and
// drives boot/reboot + the live VFS lifecycle.

import {
  RWindow as Window,
  RBox as Box,
  hexColor as hex,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";

export interface Tic80View {
  root: Window;
  /** Retained stage-composition host owned by tic80-window.ts. */
  host: Box;
}

function tic80View(cx: ViewCx): Tic80View {
  // #1a1c2c is TIC-80's default border color — the letterbox bands read as part
  // of the console. grow so window resize flows into it; minW/minH 0 so it can
  // shrink (aspectBody keeps the 256:144 frame ratio).
  const host = new Box().grow().minW(0).minH(0).relative().clip().bg(hex("#1a1c2c"));
  const root = new Window(cx.chrome).fill().p(0).bg(hex("#1a1c2c")).child(host);
  return {
    root,
    host,
  };
}

export function buildTic80View(chrome: WindowChrome): Tic80View {
  return mountView(chrome, tic80View);
}
