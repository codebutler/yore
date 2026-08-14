// Chopper body view — the toolkit shell for the Chopper window. Chopper's body
// is one dense, irreducibly-DOM game surface (a live HUD toolbar, radar canvas,
// battlefield canvas, order panel, pause menu, Net Battle lobby, end-of-game /
// countdown overlay, and HP/FUEL/AMMO statusbar — every piece driven by the
// simulation each frame), so the view provides only the Window frame + one
// full-bleed `.hostEl()` host and hands the whole surface to chopper-window.ts
// (the DOM driver). Keyboard/pointer input is owned by the driver
// (input.js → win.setKeyHandler + pointer lock). Zero app CSS here: the game
// styling is the driver's adopted sheet (the classic style.css, verbatim).

import { Window, Box, fg, bgWindow, type WindowChrome } from "../../../sdk/gui/toolkit.ts";
import type { Host } from "../../../sdk/platform/dom.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";

export interface ChopperView {
  root: Window;
  withStageHost(fn: (el: Host) => void): void;
  dispose(): void;
}

type ChopperViewBody = Omit<ChopperView, "dispose">;

function chopperView(cx: ViewCx): ChopperViewBody {
  // One full-bleed host — the whole game surface lives here, built by
  // chopper-window.ts.
  const host = new Box().grow().minW(0).minH(0);
  const root = new Window(cx.chrome).fill().minH(0).bg(bgWindow()).color(fg()).child(host);

  return {
    root,
    withStageHost: (fn) => host.hostEl(fn),
  };
}

export function buildChopperView(chrome: WindowChrome): ChopperView {
  return mountView(chrome, (cx) => chopperView(cx));
}
