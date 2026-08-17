// Solitaire body view — the toolkit chrome for the Solitaire window: a menu
// strip (the four game buttons, then the Spider difficulty selector, stats,
// undo, new, mute) over the CardTable widget (the felt board — every card,
// pile, and drag lives inside it; #627 Phase 4 absorbed the old DOM driver).
// The lifetime-stats popover is widgets here too, dismissed by the platform's
// global pointer stream exactly like the classic document-level listener.
// Zero app CSS: fluent styles + token colors only; the felt fill is the
// Window bg and the card styling is the widget's own sheet.

import { onGlobalPointerStream } from "../../../sdk/platform/dom.ts";
import { CardTable } from "../../../sdk/gui/card-table.ts";
import {
  Window,
  Box,
  Button,
  Icon,
  Label,
  Spacer,
  each,
  signal,
  computed,
  accent,
  fg,
  bgButton,
  bgWindow,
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

export interface StatsRow {
  name: string;
  value: string;
}

export interface SolitaireView {
  root: Window;
  /** The board — games mount onto it (index.ts owns the game lifecycle). */
  table: CardTable;
  setActiveGame(id: string): void;
  setCanUndo(on: boolean): void;
  /** Spider suit count (1/2/4) shows the difficulty button; null hides it. */
  setDifficulty(d: number | null): void;
  setMuted(on: boolean): void;
  setStatsRows(rows: StatsRow[]): void;
  setStatsVisible(on: boolean): void;
  isStatsVisible(): boolean;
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
  const statsVisible = signal(false);
  const statsRows = signal<StatsRow[]>([]);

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
    .attr("aria-label", "Statistics")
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

  // The felt board — fixed-size (index sizes it per game), sits top-left
  // (classic layout); the felt Window bg fills the rest.
  const table = new CardTable();

  // Lifetime-stats popover — the classic `.solitaire-stats-panel`, floating
  // over the board at the window's top-right, under the trophy button.
  const statsPanel = new Box()
    .attr("role", "dialog")
    .attr("aria-label", "Lifetime statistics")
    .absolute()
    .top(38)
    .right(8)
    .z(1000)
    .minW(200)
    .padY(8)
    .padX(10)
    .bg(bgWindow())
    .border(accent(0.4))
    .shadow("0 4px 12px rgb(0 0 0 / 0.25)")
    .font("'VT323', monospace")
    .size(15)
    .color(fg())
    .bindStyle(
      "display",
      computed(() => (statsVisible.get() ? "" : "none")),
    )
    .child(
      new Label()
        .text("Lifetime stats")
        .size(13)
        .upper()
        .letterSpacing(0.06)
        .color(fg(0.7))
        .padB(4),
    )
    .child(
      each(statsRows, (row) =>
        new Box()
          .flexRow()
          .justify("between")
          .gap(12)
          .padY(2)
          .child(new Label().text(row.name).color(fg(0.85)))
          .child(new Label().text(row.value).color(fg()).tabularNums()),
      ),
    );

  // Dismiss on the next outside pointerdown (the classic document-level
  // capture listener): armed while the panel shows; presses inside the panel
  // or on the trophy toggle are ignored (the trophy's own click closes it).
  let offDismiss: (() => void) | null = null;
  function setStatsVisible(on: boolean): void {
    statsVisible.set(on);
    if (on) {
      setTimeout(() => {
        if (!statsVisible.get() || offDismiss) return;
        offDismiss = onGlobalPointerStream({
          phase: "capture",
          onDown: (p) => {
            if (
              p.hits('[role="dialog"][aria-label="Lifetime statistics"], [aria-label="Statistics"]')
            )
              return;
            setStatsVisible(false);
          },
        });
      }, 0);
    } else if (offDismiss) {
      offDismiss();
      offDismiss = null;
    }
  }

  const root = new Window(cx.chrome)
    .flexCol()
    .fill()
    .bg(FELT)
    .color(fg())
    .child(menu)
    .child(table)
    .child(statsPanel);

  return {
    root,
    table,
    setActiveGame: (id) => activeGame.set(id),
    setCanUndo: (on) => canUndo.set(on),
    setDifficulty: (d) => difficulty.set(d),
    setMuted: (on) => muted.set(on),
    setStatsRows: (rows) => statsRows.set(rows),
    setStatsVisible,
    isStatsVisible: () => statsVisible.get(),
  };
}

export function buildSolitaireView(chrome: WindowChrome, opts: SolitaireViewOpts): SolitaireView {
  return mountView(chrome, (cx) => solitaireView(cx, opts));
}
