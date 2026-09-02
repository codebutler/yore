// view.ts — ClassiCube's window UI on the sdk/gui toolkit (DOM-free; in the
// no-DOM gate). It builds only the black retained EngineSurface stage plus a
// loading/error overlay. Native canvas realization stays renderer-private.

import {
  RWindow as Window,
  RBox as Box,
  Label,
  Throbber,
  accentColor as accent,
  hexColor as hex,
  rgbColor as rgb,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { signal, computed, type Signal } from "../../../sdk/gui/reactive.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";

export type CcState = "idle" | "ready" | "error";

export interface ClassicubeView {
  root: Window;
  screenHost: Box;
  state: Signal<CcState>;
  statusText: Signal<string>;
}

function classicubeView(cx: ViewCx): ClassicubeView {
  const state = signal<CcState>("idle");
  const statusText = signal("Loading ClassiCube…");

  // The stage host: engine.ts composes its retained EngineSurface into this box.
  const hostBox = new Box().absolute().inset(0);

  // Loading / error overlay, layered over the stage; hidden once the launcher
  // is running (state === "ready"). A spinning ClassiCube cube while it loads.
  const throbber = new Throbber("classicube")
    .color(accent(0.85))
    .bindLoading(computed(() => state.get() === "idle"));
  const overlay = new Box()
    .absolute()
    .inset(0)
    .z(2)
    .fill()
    .flexCol()
    .items("center")
    .justify("center")
    .gap(12)
    .bg(rgb(10, 12, 28, 0.94))
    .color(rgb(213, 217, 236))
    .bindHidden(computed(() => state.get() === "ready"))
    .children([throbber, new Label().bindText(statusText).size(18)]);

  const stage = new Box()
    .grow()
    .minW(0)
    .minH(0)
    .relative()
    .clip()
    .bg(hex("#000"))
    .children([hostBox, overlay]);

  const root = new Window(cx.chrome).fill().child(stage);
  return { root, screenHost: hostBox, state, statusText };
}

export function buildClassicubeView(chrome: WindowChrome): ClassicubeView {
  return mountView(chrome, classicubeView);
}
