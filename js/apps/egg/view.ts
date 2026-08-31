// Egg's complete retained view. The handheld shell is an LcdDevice composed
// from semantic base widgets, and its 48×32 display receives closed scene
// primitives rather than an app-owned drawing context.

import {
  RWindow as Window,
  RLcdDevice as LcdDevice,
  rWindow as bgWindow,
  rForeground as fg,
  type LcdDeviceAction,
} from "../../../sdk/gui/toolkit.ts";
import type { KeyInfo, WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { handleButton } from "./menu.ts";
import { drawLCD } from "./render.ts";
import { getState } from "./state.ts";

export interface EggView {
  paint(): void;
  startRender(): void;
  stopRender(): void;
  dispose(): void;
}

function actionForKey(event: KeyInfo): LcdDeviceAction | null {
  if (event.inText || event.meta || event.ctrl || event.alt) return null;
  if (event.key === "a" || event.key === "A" || event.key === "ArrowLeft") return "A";
  if (event.key === "b" || event.key === "B" || event.key === "Enter") return "B";
  if (
    event.key === "c" ||
    event.key === "C" ||
    event.key === "Escape" ||
    event.key === "ArrowRight"
  ) {
    return "C";
  }
  return null;
}

function eggView(cx: ViewCx): Omit<EggView, "dispose"> & { root: Window } {
  let timer: ReturnType<typeof setInterval> | null = null;
  const device = new LcdDevice();

  const paint = () => drawLCD(device, getState());
  const activate = (action: LcdDeviceAction) => {
    cx.chrome.activate();
    handleButton(action);
    paint();
  };
  device.onAction(activate);

  cx.chrome.onKey((event) => {
    const action = actionForKey(event);
    if (!action) return false;
    activate(action);
    return true;
  });

  const stopRender = () => {
    if (timer === null) return;
    clearInterval(timer);
    timer = null;
  };
  const startRender = () => {
    if (timer !== null) return;
    paint();
    timer = setInterval(paint, 1000 / 60);
  };

  const root = new Window(cx.chrome).fill().bg(bgWindow()).color(fg()).child(device);
  root.own(stopRender);
  paint();
  return { root, paint, startRender, stopRender };
}

export function buildEggView(chrome: WindowChrome): EggView {
  return mountView(chrome, eggView);
}
