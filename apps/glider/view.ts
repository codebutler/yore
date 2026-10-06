// Glider body view — the toolkit window for the Glider window: a New Game
// toolbar (with a control hint) over the fixed 512×342 stage host, and a
// ROOM / LIVES / SCORE statusbar. The playfield itself (the 1-bit canvas, the
// physics, the rAF loop, the game-over overlay, keyboard input) is composed by
// the DOM-free driver into the retained stage Box. Zero app CSS: fluent styles
// and typed renderer state only. Same shape as the Pinball toolkit port.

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
  stageHost: Box;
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
    cx.window.activate();
    opts.onNewGame();
  });
  // Forward every window keydown to the driver (thrust held / flip / pause);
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
    .child(new Label().text("← → thrust · SPACE flip · ESC pause").size(12).foreground(fg(0.55)));

  // The fixed-size stage host — sized + populated by glider-window.ts.
  const stageHost = new Box().flexNone();

  const label = (text: string): Label =>
    new Label().text(text).size(11).letterSpacing(0.15).uppercase().foreground(fg(0.55));
  const value = (src: ReadSignal<string>): Label =>
    new Label().displayFont().size(15).lineHeight(1.05).foreground(fg(0.95)).bindText(src);

  const statusbar = new StatusBar()
    .gap(6)
    .child(label("Room"))
    .child(value(room))
    .child(new Spacer())
    .child(label("Lives"))
    .child(value(lives))
    .child(new Label().text("·").size(15).foreground(fg(0.35)))
    .child(label("Score"))
    .child(value(score));

  const root = cx.window;
  root
    .flexCol()
    .w(512)
    .background(bgWindow())
    .foreground(fg())
    .child(toolbar)
    .child(stageHost)
    .child(statusbar);

  return {
    root,
    stageHost,
    setRoom: (text) => room.set(text),
    setLives: (text) => lives.set(text),
    setScore: (text) => score.set(text),
  };
}

export function buildGliderView(window: Window, opts: GliderViewOpts): GliderView {
  return mountView(window, (cx) => gliderView(cx, opts));
}
