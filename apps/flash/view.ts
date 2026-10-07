// Flash body view — the toolkit window for the movie window: a classic
// Win32-style menubar (File / Movie / Help, each a MenuButton owning its own
// popup) over the stage host, with a status bar below. The stage itself (the
// launch view, the per-movie Ruffle iframe, the postMessage bridge) is the
// retained FlashConsole. Native catalog/player realization stays private to
// the renderer.

import { signal } from "../../sdk/std/signal.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import {
  FlashConsole,
  type Menu,
  StatusBar,
  Toolbar,
  foregroundColor as fg,
  windowColor as bgWindow,
  Button,
} from "../../sdk/gui/toolkit.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";

export interface FlashViewOpts {
  readonly file: Menu;
  readonly movie: Menu;
  readonly help: Menu;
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
    .child(new Button("File").look("tool").menu(opts.file))
    .child(new Button("Movie").look("tool").menu(opts.movie))
    .child(new Button("Help").look("tool").menu(opts.help));

  // The movie stage host — relative + black, filled by the driver's launch
  // view / iframe. grow + minH 0 so the window can resize into it.
  const player = new FlashConsole().fill();

  const statusbar = new StatusBar().bindText(status);

  const root = cx.window;
  root
    .flexCol()
    .fill()
    .background(bgWindow())
    .foreground(fg())
    .child(menubar)
    .child(player)
    .child(statusbar);

  return {
    root,
    console: player,
    setStatus: (text) => status.set(text),
  };
}

export function buildFlashView(window: Window, opts: FlashViewOpts): FlashView {
  return mountView(window, (cx) => flashView(cx, opts));
}
