// Hearts body view — the toolkit chrome for the Hearts window: a menu strip
// (title + New + mute toggle) over the felt board host. The board itself (all
// the card DOM + interaction + overlays) is the empty host Box handed to
// hearts-window.ts (the DOM driver) via `.hostEl()`. Zero app CSS: fluent
// styles + token colors only; the board/card styling is the driver's adopted
// sheet. Mirrors the cards toolkit port (a `.hostEl()` surface + widget chrome).

import {
  Window,
  Box,
  Label,
  Button,
  Icon,
  Spacer,
  signal,
  computed,
  accent,
  fg,
  bgButton,
  bgWindow,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";

export interface HeartsViewOpts {
  onNew(): void;
  /** Flip the shared mute flag; returns the new muted state for the icon. */
  onToggleMute(): boolean;
}

export interface HeartsView {
  root: Window;
  withBoardHost(fn: (el: unknown) => void): void;
  setMuted(on: boolean): void;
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
    .child(
      new Label().text("Hearts").font("'Instrument Serif', serif").size(20).color(fg()).padX(4),
    )
    .child(new Spacer())
    .child(newBtn)
    .child(muteBtn);

  // The felt board host — sized + filled + populated by hearts-window.ts. Kept
  // flexNone so the fixed-size board sits top-left (classic layout) rather than
  // stretching to fill the window.
  const boardHost = new Box().flexNone();

  const root = new Window(cx.chrome)
    .flexCol()
    .fill()
    .bg(bgWindow())
    .color(fg())
    .child(menu)
    .child(boardHost);

  return {
    root,
    withBoardHost: (fn) => boardHost.hostEl(fn),
    setMuted: (on) => muted.set(on),
  };
}

export function buildHeartsView(chrome: WindowChrome, opts: HeartsViewOpts): HeartsView {
  return mountView(chrome, (cx) => heartsView(cx, opts));
}
