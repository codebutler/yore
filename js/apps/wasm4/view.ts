// WASM-4 retained window view. The app composes a semantic console widget;
// native launcher/player realization stays renderer-private.

import { Wasm4Console, type Window } from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";

export interface Wasm4View {
  root: Window;
  console: Wasm4Console;
}

function wasm4View(cx: ViewCx): Wasm4View {
  const console = new Wasm4Console().fill();
  cx.window.body.fill();
  return {
    root: cx.window.child(console),
    console,
  };
}

export function buildWasm4View(window: Window): Wasm4View {
  return mountView(window, wasm4View);
}
