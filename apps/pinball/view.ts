// Pinball body view — the toolkit window for the Pinball window: a New Game
// toolbar (with a control hint) over the fixed 360×600 stage host, and a
// SCORE / BALL statusbar. The playfield itself (the 2D canvas, the physics, the
// rAF loop, the game-over overlay, keyboard input) is composed by the DOM-free
// driver into the retained stage Box. Zero app CSS: fluent styles and typed
// renderer state only. Same shape as the Hearts / Tux Racer toolkit ports.

import {
  Box,
  Label,
  Button,
  Toolbar,
  StatusBar,
  Spacer,
  signal,
  foregroundColor as fg,
  windowColor as bgWindow,
  type ReadSignal,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";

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
  stageHost: Box;
  setScore(n: number): void;
  setBalls(text: string): void;
  dispose(): void;
}

type PinballViewBody = Omit<PinballView, "dispose">;

function pinballView(cx: ViewCx, opts: PinballViewOpts): PinballViewBody {
  const score = signal("0");
  const balls = signal("1 / 3");

  cx.action("new", () => {
    cx.window.activate();
    opts.onNewGame();
  });
  // Forward every window keydown to the driver (flippers held / plunger charge);
  // return its boolean so consumed keys don't scroll the desktop.
  cx.window.onKey((e) => {
    if (opts.onKeyDown(e)) e.consume();
  });

  const toolbar = new Toolbar()
    .child(
      new Button().text("New Game").onClick(() => {
        cx.dispatch("new");
      }),
    )
    .child(new Spacer())
    .child(new Label().text("← → flip · SPACE plunger").size(12).foreground(fg(0.55)));

  // The fixed-size stage host — sized + populated by pinball-window.ts.
  const stageHost = new Box().flexNone();

  const label = (text: string): Label =>
    new Label().text(text).size(11).letterSpacing(0.15).uppercase().foreground(fg(0.55));
  const value = (src: ReadSignal<string>): Label =>
    new Label().displayFont().size(15).lineHeight(1.05).foreground(fg(0.95)).bindText(src);

  const statusbar = new StatusBar()
    .gap(6)
    .child(label("Score"))
    .child(value(score))
    .child(new Spacer())
    .child(label("Ball"))
    .child(value(balls));

  const root = cx.window;
  root
    .flexCol()
    .w(360)
    .background(bgWindow())
    .foreground(fg())
    .child(toolbar)
    .child(stageHost)
    .child(statusbar);

  return {
    root,
    stageHost,
    setScore: (n) => score.set(String(n)),
    setBalls: (text) => balls.set(text),
  };
}

export function buildPinballView(window: Window, opts: PinballViewOpts): PinballView {
  return mountView(window, (cx) => pinballView(cx, opts));
}
