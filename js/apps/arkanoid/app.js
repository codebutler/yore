// Arkanoid windowed entry. No desktop windows to use as bricks — the
// game generates its own brick grid inside the cb-window.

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

const TITLE = "Arkanoid";
const APP_ID = "arkanoid-app";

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
    if (!game) {
      game = createGame(host, { bricks: true, onState: applyState });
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
    scoreEl = null;
    pauseBtn = null;
    mountPromise = null;
  }

  function applyState(state) {
    if (scoreEl) scoreEl.textContent = "SCORE " + state.score;
    if (pauseBtn) {
      pauseBtn.textContent =
        state.phase === "gameover" ? "New Game" : state.paused ? "Resume" : "Pause";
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
      minWidth: 360,
      minHeight: 320,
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
