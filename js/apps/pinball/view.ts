// Pinball body view — the toolkit chrome for the Pinball window: a New Game
// toolbar (with a control hint) over the fixed 360×600 stage host, and a
// SCORE / BALL statusbar. The playfield itself (the 2D canvas, the physics, the
// rAF loop, the game-over overlay, keyboard input) is the empty host Box handed
// to pinball-window.ts (the DOM driver) via `.hostEl()`. Zero app CSS: fluent
// styles + token colors only; the canvas/overlay styling is the driver's adopted
// sheet. Same shape as the Hearts / Tux Racer toolkit ports.

import {
  Window,
  Box,
  Label,
  Button,
  Toolbar,
  StatusBar,
  Spacer,
  signal,
  fg,
  bgWindow,
  type ReadSignal,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import type { Host } from "../../../sdk/platform/dom.ts";

export interface PinballViewOpts {
  onNewGame(): void;
  /** Window-level keydown; returns true when consumed (flippers / plunger). */
  onKeyDown(e: {
    key: string;
    ctrl: boolean;
    meta: boolean;
    alt: boolean;
    inText: boolean;
  }): boolean;
}

export interface PinballView {
  root: Window;
  withStageHost(fn: (el: Host) => void): void;
  setScore(n: number): void;
  setBalls(text: string): void;
  dispose(): void;
}

type PinballViewBody = Omit<PinballView, "dispose">;

function pinballView(cx: ViewCx, opts: PinballViewOpts): PinballViewBody {
  const score = signal("0");
  const balls = signal("1 / 3");

  cx.action("new", () => {
    cx.chrome.activate();
    opts.onNewGame();
  });
  // Forward every window keydown to the driver (flippers held / plunger charge);
  // return its boolean so consumed keys don't scroll the desktop.
  cx.chrome.onKey((e) => opts.onKeyDown(e));

  const toolbar = new Toolbar()
    .child(new Button("New Game").onClick(() => cx.dispatch("new")))
    .child(new Spacer())
    .child(new Label().text("← → flip · SPACE plunger").size(12).color(fg(0.55)));

  // The fixed-size stage host — sized + populated by pinball-window.ts.
  const stageHost = new Box().flexNone();

  const label = (text: string): Label =>
    new Label().text(text).size(11).letterSpacing(0.15).upper().color(fg(0.55));
  const value = (src: ReadSignal<string>): Label =>
    new Label()
      .font("'Bitcount Single Ink', 'VT323', monospace")
      .size(15)
      .lineHeight(1.05)
      .color(fg(0.95))
      .bindText(src);

  const statusbar = new StatusBar()
    .gap(6)
    .child(label("Score"))
    .child(value(score))
    .child(new Spacer())
    .child(label("Ball"))
    .child(value(balls));

  const root = new Window(cx.chrome)
    .flexCol()
    .w(360)
    .bg(bgWindow())
    .color(fg())
    .child(toolbar)
    .child(stageHost)
    .child(statusbar);

  return {
    root,
    withStageHost: (fn) => stageHost.hostEl(fn),
    setScore: (n) => score.set(String(n)),
    setBalls: (text) => balls.set(text),
  };
}

export function buildPinballView(chrome: WindowChrome, opts: PinballViewOpts): PinballView {
  return mountView(chrome, (cx) => pinballView(cx, opts));
}
