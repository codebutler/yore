// Tux Racer body view — retained window chrome and a black engine-surface
// host. Native canvas/HUD realization stays in the renderer-injected platform
// adapter; this view is a pure Window -> Box composition.

import {
  RWindow as Window,
  RBox as Box,
  hexColor as hex,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";

export interface TuxRacerView {
  root: Window;
  host: Box;
}

function tuxRacerView(cx: ViewCx): TuxRacerView {
  const host = new Box().grow().minW(0).minH(0).relative().clip().bg(hex("#000"));
  const root = new Window(cx.chrome).fill().p(0).bg(hex("#000")).child(host);
  return { root, host };
}

export function buildTuxRacerView(chrome: WindowChrome): TuxRacerView {
  return mountView(chrome, tuxRacerView);
}
