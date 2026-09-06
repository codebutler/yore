// Mines windowed entry. Solid minefield filling the window.
//
// DOM-free (#627 Phase 3 §2): checked with the no-DOM lib by
// tsconfig.nodom.json. Not a toolkit app — it drives yore-window/toy-shell
// directly, same shape as the other toy games (see js/lib/toy-shell-types.ts
// for the shared host contract). Every window handle this file touches is
// opaque (`unknown`) — it never unwraps one itself.

import { mountWindow, getSingletonWindow } from "../../app-mount.ts";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.ts";
import { isWindowMinimized } from "../../window-manager/window-el.ts";
import { buildToyShell, makeWindowedHost } from "../../lib/toy-shell.ts";
import type { ToyGameHandle, ToyGameState, ToyHost } from "../../lib/toy-shell-types.ts";
import { Box, Icon, Spacer, Span, ToolButton } from "../../../sdk/gui/toolkit.ts";
import { createGame } from "./game.ts";

const TITLE = "Mines";
const APP_ID = "mines-app";

export function create() {
  let win: unknown = null;
  let host: ToyHost | null = null;
  let game: ToyGameHandle | null = null;
  let mineValEl: Span | null = null;
  let timerValEl: Span | null = null;
  let stateEl: Span | null = null;
  let mountPromise: Promise<void> | null = null;

  function isVisible(): boolean {
    const w = getSingletonWindow(APP_ID);
    return !!w && !isWindowMinimized(w);
  }

  async function show(): Promise<void> {
    await ensureMounted();
    showWindowGroup(win);
    if (!game && host) {
      game = createGame(host, { onState: applyState });
      host.requestQuit = () => hide();
    }
  }

  function hide(): void {
    if (win) hideWindowGroup(win);
  }

  function onQuit(): void {
    if (game) {
      game.destroy();
      game = null;
    }
    if (host) {
      host.teardown();
      host = null;
    }
    win = null;
    mineValEl = null;
    timerValEl = null;
    stateEl = null;
    mountPromise = null;
  }

  function applyState(state: ToyGameState): void {
    if (mineValEl) mineValEl.text(String(state.remaining).padStart(3, "0"));
    if (timerValEl) timerValEl.text(String(state.seconds).padStart(3, "0"));
    if (stateEl) {
      stateEl.text(state.phase === "won" ? "CLEARED" : state.phase === "lost" ? "BOOM" : "");
    }
  }

  function ensureMounted(): Promise<void> {
    if (!mountPromise) mountPromise = buildWindow();
    return mountPromise;
  }

  // A labelled statusbar stat: `<span class="mines-stat"><icon> <val></span>`.
  // The bare space between icon and value is the visual gap (`.mines-stat` has
  // no CSS of its own) — kept as an explicit space span so it survives.
  function stat(icon: string): { widget: Box; val: Span } {
    const val = new Span("000");
    return {
      widget: new Box().inlineFlex().gap(4).child(new Icon(icon)).child(val),
      val,
    };
  }

  async function buildWindow(): Promise<void> {
    const { wrapper, toolbar, area, statusbar } = buildToyShell();

    const restartBtn = new ToolButton("New Game").onClick(() => game?.restart());
    toolbar.child(restartBtn);

    const mine = stat("bomb");
    mineValEl = mine.val;
    const timer = stat("clock");
    timerValEl = timer.val;
    stateEl = new Span();
    statusbar.child(mine.widget).child(timer.widget).child(new Spacer()).child(stateEl);

    win = await mountWindow({
      app: APP_ID,
      title: TITLE,
      singleton: true,
      minimized: true,
      isolated: true,
      minWidth: 360,
      minHeight: 320,
      width: 640,
      height: 480,
      body: wrapper,
    });
    // 40px game cells — 640×480 gives 16×12 = 192 cells (~23 mines).

    host = makeWindowedHost({ area, win, pointerEvents: "auto" });
  }

  return { show, hide, isVisible, onQuit };
}
