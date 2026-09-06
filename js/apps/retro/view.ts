// Retro body view — the toolkit window for the emulator window: a classic
// Win32-style menubar (File / Emulation / Help, each a MenuButton owning its own
// popup) over the game stage host, with a status bar below. The stage itself (the
// launch view, the per-game EmulatorJS frame, and the postMessage bridge) is the
// retained stage Box handed to retro-window.ts. Zero app CSS: fluent styles +
// token colors only.

import {
  Box,
  Toolbar,
  MenuButton,
  StatusBar,
  signal,
  foregroundColor as fg,
  hexColor as hex,
  windowColor as bgWindow,
  type Window,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import type { MenuItem } from "../../../sdk/gui/menu.ts";

export interface RetroViewOpts {
  fileMenuItems(): MenuItem[];
  emulationMenuItems(): MenuItem[];
  helpMenuItems(): MenuItem[];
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
    .child(new MenuButton("File").menu(() => opts.fileMenuItems()))
    .child(new MenuButton("Emulation").menu(() => opts.emulationMenuItems()))
    .child(new MenuButton("Help").menu(() => opts.helpMenuItems()));

  // The game stage host — relative + black, filled by the driver's launch view /
  // iframe. grow + minH 0 so the window can resize into it (classic flex:1).
  const stageHost = new Box().grow().minW(0).minH(0).relative().bg(hex("#000"));

  const statusbar = new StatusBar().bindText(status);

  const root = cx.window
    .flexCol()
    .fill()
    .bg(bgWindow())
    .color(fg())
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
