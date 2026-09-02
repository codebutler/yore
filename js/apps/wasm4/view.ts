// WASM-4 retained window view. The app composes a semantic console widget;
// native launcher/player realization stays renderer-private.

import { RWindow as Window, Wasm4Console, type WindowChrome } from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";

export interface Wasm4View {
  root: Window;
  console: Wasm4Console;
}

function wasm4View(cx: ViewCx): Wasm4View {
  const console = new Wasm4Console().fill();
  return {
    root: new Window(cx.chrome).fill().child(console),
    console,
  };
}

export function buildWasm4View(chrome: WindowChrome): Wasm4View {
  return mountView(chrome, wasm4View);
}
