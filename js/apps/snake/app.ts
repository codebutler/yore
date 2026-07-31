// Snake windowed-app entry. Lives in /Apps/Games/Beta. Mounts a yore-window
// whose body is a canvas, runs the same game logic from ./game.ts but
// with no desktop-window obstacles (the windowed host's obstacle
// queries return empty).
//
// Game state is per-window: opening the windowed Snake doesn't disturb
// the wallpaper-mode game and vice versa (separate host + separate
// createGame instance).
//
// DOM-free (#627 Phase 3 §2): checked with the no-DOM lib by
// tsconfig.nodom.json. Not a toolkit app — it drives yore-window/toy-shell
// directly, same shape as the other 7 toy games (see
// js/lib/toy-shell-types.ts for the shared host contract). Every window
// handle this file touches is opaque (`unknown`) — it never unwraps one
// itself; toy-shell.ts and the js/ window-manager seams do that internally.

import { importCss } from "../../css-import.ts";
// The toy-shell layout (.toy-shell flex column + .toy-area canvas host)
// lives in lib/toy-shell.css. toy-shell.ts adopts it into the *global*
// document, which doesn't cross into an isolated window's shadow root —
// so adopt it into this window's shadow root too via the manifest `styles`.
const shellSheet = importCss(import.meta.url, "../../lib/toy-shell.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.ts";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.ts";
import { isWindowMinimized } from "../../window-manager/window-el.ts";
import { createEl, type El } from "../../../sdk/platform/dom.ts";
import { buildToyShell, makeWindowedHost } from "../../lib/toy-shell.ts";
import type { ToyGameHandle, ToyGameState, ToyHost } from "../../lib/toy-shell-types.ts";
import { createGame } from "./game.ts";

const TITLE = "Snake";
const APP_ID = "snake-app";

export function create() {
  let win: unknown = null;
  let host: ToyHost | null = null;
  let game: ToyGameHandle | null = null;
  let scoreEl: El | null = null;
  let pauseBtn: El | null = null;
  let mountPromise: Promise<void> | null = null;

  function isVisible(): boolean {
    const w = getSingletonWindow(APP_ID);
    return !!w && !isWindowMinimized(w);
  }

  async function show(): Promise<void> {
    await ensureMounted();
    showWindowGroup(win);
    if (!game) startGame();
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
    scoreEl = null;
    pauseBtn = null;
    mountPromise = null;
  }

  function applyState(state: ToyGameState): void {
    if (scoreEl) scoreEl.text("SCORE " + state.score);
    if (pauseBtn) {
      pauseBtn.text(state.dead ? "New Game" : state.paused ? "Resume" : "Pause");
    }
  }

  function startGame(): void {
    if (!host) return;
    game = createGame(host, { onState: applyState });
    host.requestQuit = () => hide();
  }

  function ensureMounted(): Promise<void> {
    if (!mountPromise) mountPromise = buildWindow();
    return mountPromise;
  }

  async function buildWindow(): Promise<void> {
    const { wrapper, toolbar, area, statusbar } = buildToyShell();

    const restartBtn = createEl("button");
    restartBtn.addClass("yore-toolbar-btn");
    restartBtn.text("New Game");
    pauseBtn = createEl("button");
    pauseBtn.addClass("yore-toolbar-btn");
    pauseBtn.text("Pause");
    toolbar.append(restartBtn);
    toolbar.append(pauseBtn);

    scoreEl = createEl("span");
    scoreEl.text("SCORE 0");
    statusbar.append(scoreEl);

    win = await mountWindow({
      app: APP_ID,
      title: TITLE,
      singleton: true,
      minimized: true,
      isolated: true,
      styles: [shellSheet],
      minWidth: 320,
      minHeight: 280,
      width: 640,
      height: 480,
      body: wrapper,
    });
    // Default size: roomy enough for a fun playfield without dominating
    // the desktop. Eric's grid has 10px cells, so 640×480 = 64×48 cells.

    restartBtn.on("click", () => game?.restart());
    pauseBtn.on("click", () => game?.togglePause?.());

    host = makeWindowedHost({ area, win, pointerEvents: "none" });
  }

  return { show, hide, isVisible, onQuit };
}
