// Asteroids windowed entry. Vector-style space shooter inside a cb-window —
// no wallpaper twin (the obstacle-avoidance dance that Snake/Arkanoid do
// doesn't translate to free-flying physics).
//
// Mirrors the tetris app shape: mount once, keep host/game across show/hide,
// drop everything on quit.

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { buildToyShell, makeWindowedHost } from "../../lib/toy-shell.js";
import { importCss } from "../../css-import.js";
import { createGame } from "./game.js";

// The window is isolated (shadow-DOM), so the global `.toy-shell` layout CSS
// that buildToyShell adopts into `document` doesn't reach the shadow root.
// Adopt the same sheet into the root via the `styles` manifest field —
// importCss is per-URL cached, so this shares the one sheet, no duplication.
const shellSheet = importCss(import.meta.url, "../../lib/toy-shell.css");

const TITLE = "Asteroids";
const APP_ID = "asteroids-app";

export function create() {
  let win = null;
  let host = null;
  let game = null;
  let scoreEl = null;
  let livesEl = null;
  let levelEl = null;
  let pauseBtn = null;
  let mountPromise = null;

  function isVisible() {
    const w = getSingletonWindow(APP_ID);
    return !!(w && !w.classList.contains("minimized"));
  }

  async function show() {
    await ensureMounted();
    showWindowGroup(win);
    if (!game) {
      game = createGame(host, { onState: applyState });
      host.requestQuit = () => hide();
    }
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
    scoreEl = livesEl = levelEl = pauseBtn = null;
    mountPromise = null;
  }

  function applyState(state) {
    if (scoreEl) scoreEl.textContent = "SCORE " + String(state.score).padStart(5, "0");
    if (livesEl) livesEl.textContent = "LIVES " + state.lives;
    if (levelEl) levelEl.textContent = "LEVEL " + state.level;
    if (pauseBtn) {
      pauseBtn.textContent =
        state.phase === "gameover" ? "New Game" : state.phase === "paused" ? "Resume" : "Pause";
    }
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
    pauseBtn.title = "Pause (P)";
    toolbar.append(restartBtn, pauseBtn);

    scoreEl = document.createElement("span");
    scoreEl.textContent = "SCORE 00000";
    livesEl = document.createElement("span");
    livesEl.textContent = "LIVES 3";
    levelEl = document.createElement("span");
    levelEl.textContent = "LEVEL 1";
    const spacer = document.createElement("span");
    spacer.className = "spacer";
    statusbar.append(scoreEl, livesEl, spacer, levelEl);

    win = await mountWindow({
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
    });

    restartBtn.addEventListener("click", () => game?.restart());
    pauseBtn.addEventListener("click", () => game?.togglePause());

    host = makeWindowedHost({ root: area, win, pointerEvents: "auto" });
  }

  return { show, hide, isVisible, onQuit };
}
