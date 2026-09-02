// Flash body view — the toolkit chrome for the movie window: a classic
// Win32-style menubar (File / Movie / Help, each a MenuButton owning its own
// popup) over the stage host, with a status bar below. The stage itself (the
// launch view, the per-movie Ruffle iframe, the postMessage bridge) is the
// retained FlashConsole. Native catalog/player realization stays private to
// the renderer.

import { signal } from "../../../sdk/gui/reactive.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import {
  RFlashConsole as FlashConsole,
  RMenuButton as MenuButton,
  RStatusBar as StatusBar,
  RToolbar as Toolbar,
  foregroundColor as fg,
  windowColor as bgWindow,
  RWindow as Window,
} from "../../../sdk/gui/toolkit.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";

export interface FlashViewOpts {
  fileMenuItems(): unknown[];
  movieMenuItems(): unknown[];
  helpMenuItems(): unknown[];
}

export interface FlashView {
  root: Window;
  console: FlashConsole;
  setStatus(text: string): void;
  dispose(): void;
}

type FlashViewBody = Omit<FlashView, "dispose">;

function flashView(cx: ViewCx, opts: FlashViewOpts): FlashViewBody {
  const status = signal("No movie loaded");

  const menubar = new Toolbar()
    .child(new MenuButton("File").menu(() => opts.fileMenuItems()))
    .child(new MenuButton("Movie").menu(() => opts.movieMenuItems()))
    .child(new MenuButton("Help").menu(() => opts.helpMenuItems()));

  // The movie stage host — relative + black, filled by the driver's launch
  // view / iframe. grow + minH 0 so the window can resize into it.
  const player = new FlashConsole().fill();

  const statusbar = new StatusBar().bindText(status);

  const root = new Window(cx.chrome)
    .flexCol()
    .fill()
    .bg(bgWindow())
    .color(fg())
    .child(menubar)
    .child(player)
    .child(statusbar);

  return {
    root,
    console: player,
    setStatus: (text) => status.set(text),
  };
}

export function buildFlashView(chrome: WindowChrome, opts: FlashViewOpts): FlashView {
  return mountView(chrome, (cx) => flashView(cx, opts));
}
