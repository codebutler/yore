// Reversi body view — the toolkit chrome for the Reversi window: a header strip
// (score pips + counts, a centered status line, a New Game button) over the 8×8
// board host. The board itself (all the cell/disc DOM + click handling + AI
// timer) is the empty host Box handed to reversi-window.ts (the DOM driver) via
// `.hostEl()`. Zero app CSS: fluent styles + token colors only; the board styling
// is the driver's adopted sheet. Mirrors the Hearts toolkit port.

import {
  Window,
  Box,
  Label,
  Button,
  signal,
  computed,
  accent,
  fg,
  bgButton,
  bgWindow,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import type { Host } from "../../../sdk/platform/dom.ts";

export interface ReversiViewOpts {
  onNew(): void;
}

export interface ReversiView {
  root: Window;
  withBoardHost(fn: (el: Host) => void): void;
  setScore(b: number, w: number): void;
  setStatus(text: string): void;
  dispose(): void;
}

// A score pip: the classic .reversi-pip circles. Black is a filled fg disc;
// white is a bg disc with an fg ring, drawn 12px (vs 14px) to compensate for the
// border so the two read the same size (mirrors the classic CSS).
function pip(black: boolean): Box {
  const b = new Box().flexNone().rounded("50%");
  if (black) return b.w(14).h(14).bg(fg(0.9));
  return b.w(12).h(12).bg("rgb(var(--c-bg) / 1)").border("rgb(var(--c-fg) / 0.7)");
}

// The classic .reversi-new button face (16px VT323, 4px 10px, accent .4 border,
// bg-button, accent .16/.28 hover/press). Toolkit Button's default is the wider
// dialog-command face, so each differing property is overridden.
function newButton(): Button {
  return new Button("New Game")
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
        .onClick(() => cx.dispatch("new")),
    );

  // The board host — sized + populated by reversi-window.ts. Wrapped in a
  // centering row so the fixed-size board sits centered (classic
  // align-self: center inside the flex column).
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
    withBoardHost: (fn) => boardHost.hostEl(fn),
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
