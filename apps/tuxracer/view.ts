// Tux Racer body view — retained window window and a black engine-surface
// host. Native canvas/HUD realization stays in the renderer-injected platform
// adapter; this view is a pure Window -> Box composition.

import { Box, hexColor as hex, type Window } from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";

export interface TuxRacerView {
  root: Window;
  host: Box;
}

function tuxRacerView(cx: ViewCx): TuxRacerView {
  const host = new Box().grow().minW(0).minH(0).relative().clip().background(hex("#000"));
  const root = cx.window;
  root.fill().p(0).background(hex("#000")).child(host);
  return { root, host };
}

export function buildTuxRacerView(window: Window): TuxRacerView {
  return mountView(window, tuxRacerView).handle;
}
