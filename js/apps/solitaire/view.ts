// Solitaire body view — the toolkit chrome for the Solitaire window: a menu
// strip (the four game buttons, then the Spider difficulty selector, stats,
// undo, new, mute) over the felt board host. The board itself (all card DOM +
// interaction + the stats popover) is the empty host Box handed to
// solitaire-window.ts (the DOM driver) via `.hostEl()`. Zero app CSS: fluent
// styles + token colors only; the felt fill is the Window bg and the board/card
// styling is the driver's adopted sheet.

import {
  Window,
  Box,
  Button,
  Icon,
  Spacer,
  signal,
  computed,
  accent,
  fg,
  bgButton,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { GAME_ORDER, GAME_LABELS, difficultyLabel } from "./store.ts";

export interface SolitaireViewOpts {
  onSelectGame(id: string): void;
  onNew(): void;
  onUndo(): void;
  /** Flip the shared mute flag; returns the new muted state for the icon. */
  onToggleMute(): boolean;
  onStats(): void;
  onDifficulty(): void;
}

export interface SolitaireView {
  root: Window;
  withBoardHost(fn: (el: unknown) => void): void;
  setActiveGame(id: string): void;
  setCanUndo(on: boolean): void;
  /** Spider suit count (1/2/4) shows the difficulty button; null hides it. */
  setDifficulty(d: number | null): void;
  setMuted(on: boolean): void;
  dispose(): void;
}

type SolitaireViewBody = Omit<SolitaireView, "dispose">;

// The felt table — the classic `.solitaire-app` background, moved to the Window
// bg so it fills the whole window (the board is fixed-size and shorter).
const FELT =
  `radial-gradient(circle at 30% 20%, ${accent(0.08)}, transparent 60%),` +
  `radial-gradient(circle at 70% 80%, ${accent(0.1)}, transparent 55%),` +
  `${accent(0.05)}`;

// The classic `.solitaire-menu button` face (16px VT323, 4px 10px, accent
// border, bg-button, accent .12/.22 hover/press). The active game additionally
// gets the `.is-active` treatment (accent .22 fill, fg, bold).
function menuButton(label?: string): Button {
  return new Button(label)
    .minW(0)
    .size(16)
    .padX(10)
    .padY(4)
    .lineHeight(1)
    .border(accent(0.4))
    .bg(bgButton())
    .color(fg(0.9))
    .hover((s) => s.bg(accent(0.12)))
    .active((s) => s.bg(accent(0.22)));
}

function solitaireView(cx: ViewCx, opts: SolitaireViewOpts): SolitaireViewBody {
  const activeGame = signal("");
  const canUndo = signal(false);
  const difficulty = signal<number | null>(null);
  const muted = signal(false);

  cx.action("new", () => {
    cx.chrome.activate();
    opts.onNew();
  });
  cx.action("undo", () => {
    cx.chrome.activate();
    opts.onUndo();
  });
  cx.action("mute", () => muted.set(opts.onToggleMute()));
  GAME_ORDER.forEach((id, i) => {
    cx.action(`game-${i}`, () => {
      cx.chrome.activate();
      opts.onSelectGame(id);
    });
  });
  cx.bindKeys({
    n: "new",
    "mod+z": "undo",
    m: "mute",
    "1": "game-0",
    "2": "game-1",
    "3": "game-2",
    "4": "game-3",
  });

  const gameButtons = GAME_ORDER.map((id) =>
    menuButton(GAME_LABELS[id])
      .selected(
        computed(() => activeGame.get() === id),
        (s) => s.bg(accent(0.22)).color(fg()).weight(600),
      )
      .onClick(() => cx.dispatch(`game-${GAME_ORDER.indexOf(id)}`)),
  );

  const diffBtn = menuButton()
    .tooltip("Spider difficulty")
    .bindText(computed(() => difficultyLabel(difficulty.get())))
    .bindStyle(
      "display",
      computed(() => (difficulty.get() == null ? "none" : "")),
    )
    .onClick(() => opts.onDifficulty());

  const statsBtn = menuButton()
    .cls("solitaire-stats-btn")
    .tooltip("Stats")
    .onClick(() => opts.onStats())
    .child(new Icon("trophy"));

  const undoBtn = menuButton()
    .tooltip("Undo (⌘Z)")
    .bindDisabled(computed(() => !canUndo.get()))
    .onClick(() => cx.dispatch("undo"))
    .child(new Icon("undo"));

  const newBtn = menuButton("New")
    .tooltip("New game (N)")
    .onClick(() => cx.dispatch("new"));

  const muteBtn = menuButton()
    .tooltip("Mute (M)")
    .bindAttr(
      "aria-pressed",
      computed(() => (muted.get() ? "true" : "false")),
    )
    .onClick(() => cx.dispatch("mute"))
    .child(new Icon("volume-2").bindName(computed(() => (muted.get() ? "volume-x" : "volume-2"))));

  const menu = new Box()
    .flexNone()
    .flexRow()
    .items("center")
    .gap(4)
    .padX(8)
    .padY(6)
    .borderBottom(accent(0.3))
    .bg(accent(0.06))
    .children(gameButtons)
    .child(new Spacer())
    .child(diffBtn)
    .child(statsBtn)
    .child(undoBtn)
    .child(newBtn)
    .child(muteBtn);

  // Fixed-size felt board host, populated by solitaire-window.ts. flexNone so
  // it sits top-left (classic layout); the felt Window bg fills the rest.
  const boardHost = new Box().flexNone();

  const root = new Window(cx.chrome)
    .flexCol()
    .fill()
    .bg(FELT)
    .color(fg())
    .child(menu)
    .child(boardHost);

  return {
    root,
    withBoardHost: (fn) => boardHost.hostEl(fn),
    setActiveGame: (id) => activeGame.set(id),
    setCanUndo: (on) => canUndo.set(on),
    setDifficulty: (d) => difficulty.set(d),
    setMuted: (on) => muted.set(on),
  };
}

export function buildSolitaireView(chrome: WindowChrome, opts: SolitaireViewOpts): SolitaireView {
  return mountView(chrome, (cx) => solitaireView(cx, opts));
}
