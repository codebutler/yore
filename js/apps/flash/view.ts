// Flash body view — the toolkit chrome for the movie window: a classic
// Win32-style menubar (File / Movie / Help, each a MenuButton owning its own
// popup) over the stage host, with a status bar below. The stage itself (the
// launch view, the per-movie Ruffle iframe, the postMessage bridge) is the
// empty host Box handed to flash-window.ts (the DOM driver) via `.hostEl()`.
// Zero app CSS: fluent styles + token colors only; the stage/launch styling
// is the driver's adopted sheet.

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

export interface FlashViewOpts {
  fileMenuItems(): unknown[];
  movieMenuItems(): unknown[];
  helpMenuItems(): unknown[];
}

export interface FlashView {
  root: Window;
  withStageHost(fn: (el: Host) => void): void;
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

export function buildFlashView(chrome: WindowChrome, opts: FlashViewOpts): FlashView {
  return mountView(chrome, (cx) => flashView(cx, opts));
}
