// Snake windowed-app entry. Lives in /Apps/Games/Beta. Mounts a cb-window
// whose body is a canvas, runs the same game logic from ./game.js but
// with no desktop-window obstacles (the windowed host's obstacle
// queries return empty).
//
// Game state is per-window: opening the windowed Snake doesn't disturb
// the wallpaper-mode game and vice versa (separate host + separate
// createGame instance).

import { importCss } from "../../css-import.js";
// The toy-shell layout (.toy-shell flex column + .toy-area canvas host)
// lives in lib/toy-shell.css. toy-shell.js adopts it into the *global*
// document, which doesn't cross into an isolated window's shadow root —
// so adopt it into this window's shadow root too via the manifest `styles`.
const shellSheet = importCss(import.meta.url, "../../lib/toy-shell.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { buildToyShell, makeWindowedHost } from "../../lib/toy-shell.js";
import { createGame } from "./game.js";

const TITLE = "Snake";
const APP_ID = "snake-app";

export function create() {
  let win = null;
  let host = null;
  let game = null;
  let scoreEl = null;
  let pauseBtn = null;
  let mountPromise = null;

  function isVisible() {
    const w = getSingletonWindow(APP_ID);
    return !!(w && !w.classList.contains("minimized"));
  }

  async function show() {
    await ensureMounted();
    showWindowGroup(win);
    if (!game) startGame();
  }

  function hide() {
    if (win) hideWindowGroup(win);
  }

  function onQuit() {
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

  function applyState(state) {
    if (scoreEl) scoreEl.textContent = "SCORE " + state.score;
    if (pauseBtn) {
      pauseBtn.textContent = state.dead ? "New Game" : state.paused ? "Resume" : "Pause";
    }
  }

  function startGame() {
    game = createGame(host, { onState: applyState });
    host.requestQuit = () => hide();
  }

  function ensureMounted() {
    if (!mountPromise) mountPromise = buildWindow();
    return mountPromise;
  }

  async function buildWindow() {
    const { wrapper, toolbar, area, statusbar } = buildToyShell();

    const restartBtn = document.createElement("button");
    restartBtn.className = "cb-toolbar-btn";
    restartBtn.textContent = "New Game";
    pauseBtn = document.createElement("button");
    pauseBtn.className = "cb-toolbar-btn";
    pauseBtn.textContent = "Pause";
    toolbar.append(restartBtn, pauseBtn);

    scoreEl = document.createElement("span");
    scoreEl.textContent = "SCORE 0";
    statusbar.appendChild(scoreEl);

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

    restartBtn.addEventListener("click", () => game?.restart());
    pauseBtn.addEventListener("click", () => game?.togglePause());

    host = makeWindowedHost({ root: area, win, pointerEvents: "none" });
  }

  return { show, hide, isVisible, onQuit };
}
