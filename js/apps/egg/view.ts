// Egg body view — the toolkit chrome for the Egg window. Egg is a skeuomorphic
// LCD handheld: the whole device (egg-shaped plastic shell, inset LCD bezel,
// green screen glow, the 48×32 canvas, the three round A/B/C buttons, and the
// brand text) is a cohesive imperative surface, so the view builds only the
// Window frame + one centered `.hostEl()` host and hands the device DOM to
// egg-window.ts (the driver) via `.hostEl()`. The view forwards window keydown
// to the driver and exposes the device host. Zero app CSS here: the device
// styling is the driver's adopted sheet (the classic style.css, verbatim).

import type { HostEl } from "../../../sdk/platform/dom.ts";
import { Window, Box, fg, bgWindow, type WindowChrome } from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";

export interface EggViewOpts {
  /** Window-level keydown; returns true when consumed (A/B/C buttons). */
  onKeyDown(e: {
    key: string;
    ctrl: boolean;
    meta: boolean;
    alt: boolean;
    inText: boolean;
  }): boolean;
}

export interface EggView {
  root: Window;
  withDeviceHost(fn: (el: HostEl) => void): void;
  dispose(): void;
}

type EggViewBody = Omit<EggView, "dispose">;

function eggView(cx: ViewCx, opts: EggViewOpts): EggViewBody {
  // Forward every window keydown to the driver (A/B/C); return its boolean so
  // consumed keys don't scroll the desktop.
  cx.chrome.onKey((e) => opts.onKeyDown(e));

  // The device host — sized + populated by egg-window.ts (the full skeuomorphic
  // shell lives there so the toolkit doesn't have to model plastic gradients).
  const deviceHost = new Box().flexNone();

  const root = new Window(cx.chrome).flexCol().bg(bgWindow()).color(fg()).child(deviceHost);

  return {
    root,
    withDeviceHost: (fn) => deviceHost.hostEl(fn),
  };
}

export function buildEggView(chrome: WindowChrome, opts: EggViewOpts): EggView {
  return mountView(chrome, (cx) => eggView(cx, opts));
}
