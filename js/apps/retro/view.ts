// Retro body view — the toolkit chrome for the emulator window: a classic
// Win32-style menubar (File / Emulation / Help, each a MenuButton owning its own
// popup) over the game stage host, with a status bar below. The stage itself (the
// launch view, the per-game EmulatorJS iframe, the postMessage bridge) is the
// empty host Box handed to retro-window.ts (the DOM driver) via `.hostEl()`. Zero
// app CSS: fluent styles + token colors only; the stage/launch styling is the
// driver's adopted sheet.

import {
  Window,
  Box,
  Toolbar,
  MenuButton,
  StatusBar,
  signal,
  fg,
  bgWindow,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import type { Host } from "../../../sdk/platform/dom.ts";

export interface RetroViewOpts {
  fileMenuItems(): unknown[];
  emulationMenuItems(): unknown[];
  helpMenuItems(): unknown[];
}

export interface RetroView {
  root: Window;
  withStageHost(fn: (el: Host) => void): void;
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
  const stageHost = new Box().grow().minW(0).minH(0).relative().bg("#000");

  const statusbar = new StatusBar().bindText(status);

  const root = new Window(cx.chrome)
    .flexCol()
    .fill()
    .bg(bgWindow())
    .color(fg())
    .child(menubar)
    .child(stageHost)
    .child(statusbar);

  return {
    root,
    withStageHost: (fn) => stageHost.hostEl(fn),
    setStatus: (text) => status.set(text),
  };
}

export function buildRetroView(chrome: WindowChrome, opts: RetroViewOpts): RetroView {
  return mountView(chrome, (cx) => retroView(cx, opts));
}
