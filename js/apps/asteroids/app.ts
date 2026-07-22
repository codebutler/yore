// Asteroids windowed entry. Vector-style space shooter inside a cb-window —
// no wallpaper twin (the obstacle-avoidance dance that Snake/Arkanoid do
// doesn't translate to free-flying physics).
//
// Mirrors the tetris app shape: mount once, keep host/game across show/hide,
// drop everything on quit.
//
// Platform El driver: all DOM operations routed through the platform handle
// (sdk/platform/dom.ts), zero lib-dom types. Not a toolkit app — it drives
// cb-window/toy-shell directly, same shape as the other 7 toy games (see
// js/lib/toy-shell-types.ts for the shared cast seam).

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
import { importCss } from "../../css-import.ts";
import { createEl, wrapEl, type El } from "../../../sdk/platform/dom.ts";
import { createGame as createGameRaw } from "./game.ts";

const ToyShell = ToyShellRaw as unknown as ToyShellModule;
const createGame = createGameRaw as unknown as CreateGameFn;

// The window is isolated (shadow-DOM), so the global `.toy-shell` layout CSS
// that buildToyShell adopts into `document` doesn't reach the shadow root.
// Adopt the same sheet into the root via the `styles` manifest field —
// importCss is per-URL cached, so this shares the one sheet, no duplication.
const shellSheet = importCss(import.meta.url, "../../lib/toy-shell.css");

const TITLE = "Asteroids";
const APP_ID = "asteroids-app";

export function create() {
  let win: HTMLElement | null = null;
  let host: ToyHost | null = null;
  let game: ToyGameHandle | null = null;
  let scoreEl: El | null = null;
  let livesEl: El | null = null;
  let levelEl: El | null = null;
  let pauseBtn: El | null = null;
  let mountPromise: Promise<void> | null = null;

  function isVisible(): boolean {
    const w = getSingletonWindow(APP_ID) as HTMLElement | null;
    return !!(w && !wrapEl(w).hasClass("minimized"));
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
    const { wrapper, toolbar, area, statusbar } = ToyShell.buildToyShell();

    const restartBtn = createEl("button");
    restartBtn.addClass("cb-toolbar-btn");
    restartBtn.text("New Game");
    pauseBtn = createEl("button");
    pauseBtn.addClass("cb-toolbar-btn");
    pauseBtn.text("Pause");
    pauseBtn.attr("title", "Pause (P)");
    toolbar.append(restartBtn.raw, pauseBtn.raw);

    scoreEl = createEl("span");
    scoreEl.text("SCORE 00000");
    livesEl = createEl("span");
    livesEl.text("LIVES 3");
    levelEl = createEl("span");
    levelEl.text("LEVEL 1");
    const spacer = createEl("span");
    spacer.addClass("spacer");
    statusbar.append(scoreEl.raw, livesEl.raw, spacer.raw, levelEl.raw);

    const windowEl = (await mountWindow({
      app: APP_ID,
      title: TITLE,
      singleton: true,
      minimized: true,
      isolated: true,
      styles: [shellSheet],
      minWidth: 380,
      minHeight: 360,
      width: 640,
      height: 480,
      body: wrapper,
    })) as unknown as HTMLElement;
    win = windowEl;

    restartBtn.on("click", () => game?.restart());
    pauseBtn.on("click", () => game?.togglePause?.());

    host = ToyShell.makeWindowedHost({ root: area, win: windowEl, pointerEvents: "auto" });
  }

  return { show, hide, isVisible, onQuit };
}
