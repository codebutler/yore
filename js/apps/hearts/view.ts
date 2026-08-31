// Hearts body view — the toolkit chrome for the Hearts window: a menu strip
// (title + New + mute toggle) over the CardTable widget (the felt board —
// every card element and press gesture lives inside it; #627 Phase 4 absorbed
// the old DOM driver), plus the in-board overlay chrome as widgets: the Pass
// button, the score panel, and the match-over card, all positioned absolutely
// in board coordinates as the widget's children. Zero app CSS.

import { CardTable } from "../../../sdk/gui/card-table.ts";
import {
  Window,
  Box,
  Grid,
  Label,
  Button,
  Icon,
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
import type { MatchOverRow } from "./hearts.ts";

export interface HeartsViewOpts {
  onNew(): void;
  /** Flip the shared mute flag; returns the new muted state for the icon. */
  onToggleMute(): boolean;
  /** The board's Pass button (pass-select phase). */
  onPassClick(): void;
  /** The match-over card's "New Match" button. */
  onNewMatch(): void;
}

export interface HeartsView {
  root: Window;
  /** The board — index mounts hearts.ts onto it. */
  table: CardTable;
  setMuted(on: boolean): void;
  setPassVisible(on: boolean): void;
  setPassEnabled(on: boolean): void;
  setScoreRows(rows: string[]): void;
  showMatchOver(rows: MatchOverRow[]): void;
  hideMatchOver(): void;
  dispose(): void;
}

// The classic `.hearts-menu button` face (16px VT323, 4px 10px, accent border,
// bg-button, accent .12/.22 hover/press) — mirrored here so the port matches
// what painted. Toolkit Button's default is the wider dialog-command face, so
// each property that differs is overridden.
function menuButton(label?: string): Button {
  const b = new Button(label)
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
  return b;
}

type HeartsViewBody = Omit<HeartsView, "dispose">;

function heartsView(cx: ViewCx, opts: HeartsViewOpts): HeartsViewBody {
  const muted = signal(false);
  const passVisible = signal(false);
  const passEnabled = signal(false);
  const scoreRows = signal<string[]>([]);
  const matchOver = signal<MatchOverRow[] | null>(null);

  cx.action("new", () => {
    cx.chrome.activate();
    opts.onNew();
  });
  cx.action("mute", () => muted.set(opts.onToggleMute()));
  cx.bindKeys({ n: "new", m: "mute" });

  const newBtn = menuButton("New")
    .tooltip("New game (N)")
    .onClick(() => cx.dispatch("new"));
  const muteBtn = menuButton()
    .tooltip("Mute (M)")
    .bindPressed(muted)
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
    .child(
      new Label().text("Hearts").font("'Instrument Serif', serif").size(20).color(fg()).padX(4),
    )
    .child(new Spacer())
    .child(newBtn)
    .child(muteBtn);

  // ── the board + its overlay chrome ──

  const table = new CardTable().felt();
  const tableHost = new Box().relative().flexNone();

  // The classic `.hearts-pass-btn`: centered at the board's top edge.
  const passBtn = new Button("Pass")
    .absolute()
    .top(6)
    // The retained table's 14px content padding lives inside its temporary
    // legacy host; offset the host midpoint back to the original content-box
    // midpoint until this overlay joins the retained root.
    .left("calc(50% - 14px)")
    .translate("-50%")
    .minW(0)
    .font("'VT323', monospace")
    .size(16)
    .padY(4)
    .padX(16)
    .border(accent(0.6))
    .bg(accent(0.18))
    .color(fg())
    .bindDisabled(computed(() => !passEnabled.get()))
    .bindStyle(
      "display",
      computed(() => (passVisible.get() ? "" : "none")),
    )
    .bindStyle(
      "opacity",
      computed(() => (passEnabled.get() ? "" : "0.45")),
    )
    .onClick(() => opts.onPassClick());

  // The classic `.hearts-score`: top-right, one line per seat.
  const scorePanel = new Box()
    .absolute()
    .top(6)
    .right(8)
    .size(14)
    .color(fg(0.8))
    .align("right")
    .noPointer()
    // The flexCol+gap live on each()'s own host (the rows' real parent) so
    // the 2px row gap actually applies — on the outer box it would only
    // space the single host.
    .child(
      each(scoreRows, (row) => new Label().text(row))
        .flexCol()
        .gap(2),
    );

  // The classic `.hearts-match-over` + `.hearts-match-card` overlay.
  const matchRows = computed(() => matchOver.get() ?? []);
  const matchTitle = computed(() => {
    const rows = matchOver.get();
    return rows && rows.length ? `${rows[0].seat} wins` : "";
  });
  const matchCard = new Box()
    .minW(240)
    .padY(18)
    .padX(22)
    .bg(bgWindow())
    .border(accent(0.5))
    .shadow("0 8px 24px rgb(0 0 0 / 0.4)")
    .font("'VT323', monospace")
    .color(fg())
    .align("center")
    .child(
      new Label()
        .bindText(matchTitle)
        .font("'Instrument Serif', serif")
        .weight(400)
        .size(30)
        .letterSpacing(0.02)
        .padB(12),
    )
    .child(
      each(matchRows, (row) =>
        new Grid()
          .gridCols("24px 1fr auto")
          .gap(8)
          .padY(4)
          .padX(6)
          .size(18)
          .when(row.winner, (w) => w.bg(accent(0.16)).weight(600))
          .child(new Label().text(String(row.place) + "."))
          .child(new Label().text(row.seat))
          .child(new Label().text(String(row.score))),
      ),
    )
    .child(
      new Box()
        .padT(14)
        .flexRow()
        .justify("center")
        .child(
          new Button("New Match")
            .minW(0)
            .font("'VT323', monospace")
            .size(16)
            .padY(6)
            .padX(18)
            .border(accent(0.6))
            .bg(accent(0.18))
            .color(fg())
            .hover((s) => s.bg(accent(0.28)))
            .onClick(() => opts.onNewMatch()),
        ),
    );
  const matchOverlay = new Box()
    .absolute()
    .inset(0)
    .flexRow()
    .items("center")
    .justify("center")
    .bg("rgb(0 0 0 / 0.35)")
    .z(1500)
    .backdropBlur(2)
    .bindStyle(
      "display",
      computed(() => (matchOver.get() ? "" : "none")),
    )
    .child(matchCard);

  tableHost.child(passBtn).child(scorePanel).child(matchOverlay);
  // Mount the card scene after the ordinary overlays: card z-bands then paint
  // over pass/score chrome exactly as before, while matchOverlay's explicit
  // z(1500) still wins for the end-of-match modal.
  tableHost.mountRetainedRoot(table);

  const root = new Window(cx.chrome)
    .flexCol()
    .fill()
    .bg(bgWindow())
    .color(fg())
    .child(menu)
    .child(tableHost);

  return {
    root,
    table,
    setMuted: (on) => muted.set(on),
    setPassVisible: (on) => passVisible.set(on),
    setPassEnabled: (on) => passEnabled.set(on),
    setScoreRows: (rows) => scoreRows.set(rows),
    showMatchOver: (rows) => matchOver.set(rows),
    hideMatchOver: () => matchOver.set(null),
  };
}

export function buildHeartsView(chrome: WindowChrome, opts: HeartsViewOpts): HeartsView {
  return mountView(chrome, (cx) => heartsView(cx, opts));
}
