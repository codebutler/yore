// Glider body view — the toolkit chrome for the Glider window: a New Game
// toolbar (with a control hint) over the fixed 512×342 stage host, and a
// ROOM / LIVES / SCORE statusbar. The playfield itself (the 1-bit canvas, the
// physics, the rAF loop, the game-over overlay, keyboard input) is the empty
// host Box handed to the DOM-FREE driver glider-window.ts via `.hostEl()`. Zero
// app CSS: fluent styles + token colors only; the canvas/overlay styling is the
// driver's adopted sheet. Same shape as the Pinball toolkit port.

import type { HostEl } from "../../../sdk/platform/dom.ts";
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

export interface GliderViewOpts {
  onNewGame(): void;
  /** Window-level keydown; returns true when consumed (thrust / flip / pause). */
  onKeyDown(e: {
    key: string;
    ctrl: boolean;
    meta: boolean;
    alt: boolean;
    inText: boolean;
  }): boolean;
}

export interface GliderView {
  root: Window;
  withStageHost(fn: (el: HostEl) => void): void;
  setRoom(text: string): void;
  setLives(text: string): void;
  setScore(text: string): void;
  dispose(): void;
}

type GliderViewBody = Omit<GliderView, "dispose">;

function gliderView(cx: ViewCx, opts: GliderViewOpts): GliderViewBody {
  const room = signal("—");
  const lives = signal("3");
  const score = signal("0");

  cx.action("new", () => {
    cx.chrome.activate();
    opts.onNewGame();
  });
  // Forward every window keydown to the driver (thrust held / flip / pause);
  // return its boolean so consumed keys don't scroll the desktop.
  cx.chrome.onKey((e) => opts.onKeyDown(e));

  const toolbar = new Toolbar()
    .child(new Button("New Game").onClick(() => cx.dispatch("new")))
    .child(new Spacer())
    .child(new Label().text("← → thrust · SPACE flip · ESC pause").size(12).color(fg(0.55)));

  // The fixed-size stage host — sized + populated by glider-window.ts.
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
    .child(label("Room"))
    .child(value(room))
    .child(new Spacer())
    .child(label("Lives"))
    .child(value(lives))
    .child(new Label().text("·").size(15).color(fg(0.35)))
    .child(label("Score"))
    .child(value(score));

  const root = new Window(cx.chrome)
    .flexCol()
    .w(512)
    .bg(bgWindow())
    .color(fg())
    .child(toolbar)
    .child(stageHost)
    .child(statusbar);

  return {
    root,
    withStageHost: (fn) => stageHost.hostEl(fn),
    setRoom: (text) => room.set(text),
    setLives: (text) => lives.set(text),
    setScore: (text) => score.set(text),
  };
}

export function buildGliderView(chrome: WindowChrome, opts: GliderViewOpts): GliderView {
  return mountView(chrome, (cx) => gliderView(cx, opts));
}
