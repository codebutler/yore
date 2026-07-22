// Snake windowed-app entry. Lives in /Apps/Games/Beta. Mounts a cb-window
// whose body is a canvas, runs the same game logic from ./game.js but
// with no desktop-window obstacles (the windowed host's obstacle
// queries return empty).
//
// Game state is per-window: opening the windowed Snake doesn't disturb
// the wallpaper-mode game and vice versa (separate host + separate
// createGame instance).
//
// DOM-typed driver: checked with the real `dom` lib by tsconfig.drivers.json
// (whose `files` list also exempts it from the no-DOM gate), zero `any`. Not
// a toolkit app — it drives cb-window/toy-shell directly, same shape as the
// other 7 toy games (see js/lib/toy-shell-types.ts for the shared cast seam).

import { importCss } from "../../css-import.ts";
import { createEl, wrapEl, wrapUnknown, type El } from "../../../sdk/platform/dom.ts";
// The toy-shell layout (.toy-shell flex column + .toy-area canvas host)
// lives in lib/toy-shell.css. toy-shell.js adopts it into the *global*
// document, which doesn't cross into an isolated window's shadow root —
// so adopt it into this window's shadow root too via the manifest `styles`.
const shellSheet = importCss(import.meta.url, "../../lib/toy-shell.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.ts";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.ts";
import * as ToyShellRaw from "../../lib/toy-shell.ts";
import type {
  CreateGameFn,
  ToyGameHandle,
  ToyGameState,
  ToyHost,
  ToyShellModule,
} from "../../lib/toy-shell-types.ts";
import { createGame as createGameRaw } from "./game.ts";

const ToyShell = ToyShellRaw as unknown as ToyShellModule;
const createGame = createGameRaw as unknown as CreateGameFn;

const TITLE = "Snake";
const APP_ID = "snake-app";

export function create() {
  let win: El | null = null;
  let host: ToyHost | null = null;
  let game: ToyGameHandle | null = null;
  let scoreEl: El | null = null;
  let pauseBtn: El | null = null;
  let mountPromise: Promise<void> | null = null;

  function isVisible(): boolean {
    const w = getSingletonWindow(APP_ID);
    return !!(w && !wrapUnknown(w).hasClass("minimized"));
  }

  async function show(): Promise<void> {
    await ensureMounted();
    showWindowGroup(win?.raw);
    if (!game) startGame();
  }

  function hide(): void {
    if (win) hideWindowGroup(win.raw);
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
    const { wrapper, toolbar, area, statusbar } = ToyShell.buildToyShell();

    const restartBtn = createEl("button");
    restartBtn.addClass("cb-toolbar-btn");
    restartBtn.text("New Game");
    pauseBtn = createEl("button");
    pauseBtn.addClass("cb-toolbar-btn");
    pauseBtn.text("Pause");
    wrapEl(toolbar).append(restartBtn);
    wrapEl(toolbar).append(pauseBtn);

    scoreEl = createEl("span");
    scoreEl.text("SCORE 0");
    wrapEl(statusbar).append(scoreEl);

    const mountedEl = await mountWindow({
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

    win = wrapUnknown(mountedEl);

    restartBtn.on("click", () => game?.restart());
    pauseBtn.on("click", () => game?.togglePause?.());

    host = ToyShell.makeWindowedHost({ root: area, win: win.raw, pointerEvents: "none" });
  }

  return { show, hide, isVisible, onQuit };
}
