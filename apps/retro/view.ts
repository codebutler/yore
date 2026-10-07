// Retro body view — the toolkit window for the emulator window: a classic
// Win32-style menubar (File / Emulation / Help, each a MenuButton owning its own
// popup) over the game stage host, with a status bar below. The stage itself (the
// launch view, the per-game EmulatorJS frame, and the postMessage bridge) is the
// retained stage Box handed to retro-window.ts. Zero app CSS: fluent styles +
// token colors only.

import {
  Box,
  Toolbar,
  type Menu,
  StatusBar,
  signal,
  foregroundColor as fg,
  hexColor as hex,
  windowColor as bgWindow,
  type Window,
  Button,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";

export interface RetroViewOpts {
  readonly file: Menu;
  readonly emulation: Menu;
  readonly help: Menu;
}

export interface RetroView {
  root: Window;
  stageHost: Box;
  parentWindow: Window;
  setStatus(text: string): void;
  dispose(): void;
}

type RetroViewBody = Omit<RetroView, "dispose">;

function retroView(cx: ViewCx, opts: RetroViewOpts): RetroViewBody {
  const status = signal("No game loaded");

  const menubar = new Toolbar()
    .child(new Button("File").look("tool").menu(opts.file))
    .child(new Button("Emulation").look("tool").menu(opts.emulation))
    .child(new Button("Help").look("tool").menu(opts.help));

  // The game stage host — relative + black, filled by the driver's launch view /
  // iframe. grow + minH 0 so the window can resize into it (classic flex:1).
  const stageHost = new Box().grow().minW(0).minH(0).relative().background(hex("#000"));

  const statusbar = new StatusBar().bindText(status);

  const root = cx.window;
  root
    .flexCol()
    .fill()
    .background(bgWindow())
    .foreground(fg())
    .child(menubar)
    .child(stageHost)
    .child(statusbar);

  return {
    root,
    stageHost,
    parentWindow: cx.window,
    setStatus: (text) => status.set(text),
  };
}

export function buildRetroView(window: Window, opts: RetroViewOpts): RetroView {
  return mountView(window, (cx) => retroView(cx, opts));
}
