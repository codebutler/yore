// view.ts — ClassiCube's window UI on the sdk/gui toolkit (DOM-free; in the
// no-DOM gate). It builds only the black stage + a loading/error overlay and
// hands the stage's raw element out via `Widget.hostEl` — the genuinely
// DOM-owning wasm host (engine.js) mounts its <canvas> into it and binds
// emscripten there. Same `.hostEl()` escape-hatch pattern as Machines' guest
// screen (screen-host.ts): the host
// element is an opaque `Host` here, passed straight to engine.js.

import { Window, Box, Throbber } from "../../../sdk/gui/toolkit.ts";
import {
  RBox as RetainedBox,
  RLabel as RetainedLabel,
  rAccent as accent,
  rRgb as rgb,
} from "../../../sdk/gui/toolkit.ts";
import { signal, computed, type Signal } from "../../../sdk/gui/reactive.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";

export type CcState = "idle" | "ready" | "error";

export interface ClassicubeView {
  root: Window;
  screenHost: Box;
  state: Signal<CcState>;
  statusText: Signal<string>;
}

export function buildClassicubeView(chrome: WindowChrome): ClassicubeView {
  const state = signal<CcState>("idle");
  const statusText = signal("Loading ClassiCube…");

  // The stage host: engine.js mounts its <canvas> into this box.
  const hostBox = new Box().absolute().inset(0);

  // Loading / error overlay, layered over the stage; hidden once the launcher
  // is running (state === "ready"). A spinning ClassiCube cube while it loads.
  // The outer compatibility box only mounts the retained overlay while the
  // engine's native canvas host remains on the legacy capability seam.
  const throbber = new Throbber("classicube")
    .color(accent(0.85))
    .bindLoading(computed(() => state.get() === "idle"));
  const overlayInner = new RetainedBox()
    .fill()
    .flexCol()
    .items("center")
    .justify("center")
    .gap(12)
    .bg(rgb(10, 12, 28, 0.94))
    .color(rgb(213, 217, 236))
    .children([throbber, new RetainedLabel().bindText(statusText).size(18)]);
  const overlay = new Box()
    .absolute()
    .inset(0)
    .z(2)
    .bindHidden(computed(() => state.get() === "ready"));
  overlay.mountRetainedRoot(overlayInner);

  const stage = new Box()
    .grow()
    .minW(0)
    .minH(0)
    .relative()
    .clip()
    .bg("#000")
    .children([hostBox, overlay]);

  const root = new Window(chrome).fill().child(stage);
  return { root, screenHost: hostBox, state, statusText };
}
