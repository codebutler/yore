// view.ts — ClassiCube's window UI on the sdk/gui toolkit (DOM-free; in the
// no-DOM gate). It builds only the black stage + a loading/error overlay and
// hands the stage's raw element out via `Widget.hostEl` — the genuinely
// DOM-owning wasm host (engine.js) mounts its <canvas> into it and binds
// emscripten there. Same `.hostEl()` escape-hatch pattern as Surf's iframe
// (iframe-driver.ts) and Machines' guest screen (screen-host.ts): the host
// element is an opaque `Host` here, passed straight to engine.js.

import {
  Window,
  Box,
  Label,
  Throbber,
  signal,
  computed,
  accent,
  type Signal,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import type { Host } from "../../../sdk/platform/dom.ts";

export type CcState = "idle" | "ready" | "error";

export interface ClassicubeView {
  root: Window;
  /** Opaque host handle (see `Widget.hostEl`) — engine.js mounts the WebGL
   *  <canvas> into this. Never read/unwrapped in .ts app code; pass through. */
  screenHost: Host;
  state: Signal<CcState>;
  statusText: Signal<string>;
}

export function buildClassicubeView(chrome: WindowChrome): ClassicubeView {
  const state = signal<CcState>("idle");
  const statusText = signal("Loading ClassiCube…");

  // The stage host: engine.js mounts its <canvas> into this box.
  const hostBox = new Box().absolute().inset(0);
  let screenHost: Host | null = null;
  hostBox.hostEl((el) => {
    screenHost = el;
  });

  // Loading / error overlay, layered over the stage; hidden once the launcher
  // is running (state === "ready"). A spinning ClassiCube cube while it loads.
  // bindHidden rides the OUTER box (no inline display of its own, so the UA
  // `hidden` display:none applies); the inner box owns the flex layout — a
  // flex widget's inline `display:flex` would beat `[hidden]` (toolkit.ts's
  // bindHidden caveat).
  const throbber = new Throbber("classicube")
    .color(accent(0.85))
    .bindLoading(computed(() => state.get() === "idle"));
  const overlayInner = new Box()
    .fill()
    .flexCol()
    .items("center")
    .justify("center")
    .gap(12)
    .bg("rgb(10 12 28 / 0.94)")
    .color("#d5d9ec")
    .children([throbber, new Label().bindText(statusText).size(18)]);
  const overlay = new Box()
    .absolute()
    .inset(0)
    .z(2)
    .bindHidden(computed(() => state.get() === "ready"))
    .child(overlayInner);

  const stage = new Box()
    .grow()
    .minW(0)
    .minH(0)
    .relative()
    .clip()
    .bg("#000")
    .children([hostBox, overlay]);

  const root = new Window(chrome).fill().child(stage);
  // `.hostEl()` above fires synchronously, so this is set by now — TS
  // control-flow narrowing doesn't reach across that closure boundary.
  return { root, screenHost: screenHost!, state, statusText };
}
