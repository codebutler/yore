// Reversi body view — the toolkit chrome for the Reversi window: a header strip
// (score pips + counts, a centered status line, a New Game button) over the 8×8
// retained board. The board cells, discs, legal-move affordances, click handling,
// and AI timer are composed by reversi-window.ts from the same semantic retained
// widgets. Zero app CSS or native host handoff is involved.

import { signal, computed } from "../../../sdk/gui/reactive.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import {
  RWindow as Window,
  RBox as Box,
  RLabel as Label,
  RButton as Button,
  rAccent as accent,
  rBackground as background,
  rForeground as fg,
  rButton as bgButton,
  rWindow as bgWindow,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";

export interface ReversiViewOpts {
  onNew(): void;
}

export interface ReversiView {
  root: Window;
  boardHost: Box;
  setScore(b: number, w: number): void;
  setStatus(text: string): void;
  dispose(): void;
}

// A score pip: the classic .reversi-pip circles. Black is a filled fg disc;
// white is a bg disc with an fg ring, drawn 12px (vs 14px) to compensate for the
// border so the two read the same size (mirrors the classic CSS).
function pip(black: boolean): Box {
  const b = new Box().flexNone().rounded(999);
  if (black) return b.w(14).h(14).bg(fg(0.9));
  return b.w(12).h(12).bg(background()).border(fg(0.7));
}

// The classic .reversi-new button face (16px VT323, 4px 10px, accent .4 border,
// bg-button, accent .16/.28 hover/press). Toolkit Button's default is the wider
// dialog-command face, so each differing property is overridden.
function newButton(): Button {
  return new Button()
    .text("New Game")
    .minW(0)
    .size(16)
    .padX(10)
    .padY(4)
    .lineHeight(1)
    .border(accent(0.4))
    .bg(bgButton())
    .color(fg(0.9))
    .hover((s) => s.bg(accent(0.16)))
    .active((s) => s.bg(accent(0.28)));
}

type ReversiViewBody = Omit<ReversiView, "dispose">;

function reversiView(cx: ViewCx, opts: ReversiViewOpts): ReversiViewBody {
  const scoreB = signal(2);
  const scoreW = signal(2);
  const status = signal("Black to move");

  cx.action("new", () => {
    cx.chrome.activate();
    opts.onNew();
  });
  cx.bindKeys({ n: "new" });

  const score = (black: boolean, val: () => number): Box =>
    new Box()
      .inlineFlex()
      .items("center")
      .gap(4)
      .minW(44)
      .child(pip(black))
      .child(new Label().bindText(computed(() => String(val()))));

  const statusLabel = new Label()
    .grow()
    .align("center")
    .size(18)
    .color(fg(0.9))
    .nowrap()
    .clip()
    .ellipsis()
    .bindText(status);

  const header = new Box()
    .flexNone()
    .flexRow()
    .items("center")
    .gap(10)
    .padX(6)
    .padY(4)
    .border(accent(0.3))
    .bg(accent(0.04))
    .size(18)
    .color(fg(0.9))
    .child(
      new Box()
        .flexRow()
        .gap(10)
        .child(score(true, () => scoreB.get()))
        .child(score(false, () => scoreW.get())),
    )
    .child(statusLabel)
    .child(
      newButton()
        .tooltip("New game (N)")
        .onClick(() => {
          cx.dispatch("new");
        }),
    );

  // The retained board owner is populated by reversi-window.ts. The centering
  // row keeps the fixed-size grid aligned exactly like the classic view.
  const boardHost = new Box().flexNone();
  const boardRow = new Box().flexNone().flexRow().justify("center").child(boardHost);

  const root = new Window(cx.chrome)
    .flexCol()
    .fill()
    .gap(8)
    .p(10)
    .bg(bgWindow())
    .color(fg())
    .child(header)
    .child(boardRow);

  return {
    root,
    boardHost,
    setScore: (b, w) => {
      scoreB.set(b);
      scoreW.set(w);
    },
    setStatus: (text) => status.set(text),
  };
}

export function buildReversiView(chrome: WindowChrome, opts: ReversiViewOpts): ReversiView {
  return mountView(chrome, (cx) => reversiView(cx, opts));
}
