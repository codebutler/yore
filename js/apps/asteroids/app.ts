// Asteroids windowed entry. Vector-style space shooter inside a yore-window —
// no wallpaper twin (the obstacle-avoidance dance that Snake/Arkanoid do
// doesn't translate to free-flying physics).
//
// Mirrors the tetris app shape: mount once, keep host/game across show/hide,
// drop everything on quit.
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
import { Spacer, Span, ToolButton } from "../../../sdk/gui/toolkit.ts";

import { createGame } from "./game.ts";

// The window is isolated (shadow-DOM), so the global `.toy-shell` layout CSS
// that buildToyShell adopts into `document` doesn't reach the shadow root.
// Adopt the same sheet into the root via the `styles` manifest field —
// importCss is per-URL cached, so this shares the one sheet, no duplication.
const TITLE = "Asteroids";
const APP_ID = "asteroids-app";

export function create() {
  let win: unknown = null;
  let host: ToyHost | null = null;
  let game: ToyGameHandle | null = null;
  let scoreEl: Span | null = null;
  let livesEl: Span | null = null;
  let levelEl: Span | null = null;
  let pauseBtn: ToolButton | null = null;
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
    scoreEl = livesEl = levelEl = pauseBtn = null;
    mountPromise = null;
  }

  function applyState(state: ToyGameState): void {
    if (scoreEl) scoreEl.text("SCORE " + String(state.score).padStart(5, "0"));
    if (livesEl) livesEl.text("LIVES " + state.lives);
    if (levelEl) levelEl.text("LEVEL " + state.level);
    if (pauseBtn) {
      pauseBtn.text(
        state.phase === "gameover" ? "New Game" : state.phase === "paused" ? "Resume" : "Pause",
      );
    }
  }

  function ensureMounted(): Promise<void> {
    if (!mountPromise) mountPromise = buildWindow();
    return mountPromise;
  }

  async function buildWindow(): Promise<void> {
    const { wrapper, toolbar, area, statusbar } = buildToyShell();

    const restartBtn = new ToolButton("New Game").onClick(() => game?.restart());
    pauseBtn = new ToolButton("Pause").tooltip("Pause (P)").onClick(() => game?.togglePause?.());
    toolbar.child(restartBtn).child(pauseBtn);

    scoreEl = new Span("SCORE 00000");
    livesEl = new Span("LIVES 3");
    levelEl = new Span("LEVEL 1");
    statusbar.child(scoreEl).child(livesEl).child(new Spacer()).child(levelEl);

    win = await mountWindow({
      app: APP_ID,
      title: TITLE,
      singleton: true,
      minimized: true,
      isolated: true,
      minWidth: 380,
      minHeight: 360,
      width: 640,
      height: 480,
      body: wrapper,
    });

    host = makeWindowedHost({ area, win, pointerEvents: "auto" });
  }

  return { show, hide, isVisible, onQuit };
}
