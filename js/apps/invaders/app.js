// Invaders windowed entry. No walls; bullets and bombs travel freely
// between the player and the alien fleet.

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

const TITLE = "Invaders";
const APP_ID = "invaders-app";

export function create() {
  let win = null;
  let host = null;
  let game = null;
  let scoreEl = null;
  let livesEl = null;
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
    scoreEl = null;
    livesEl = null;
    mountPromise = null;
  }

  function applyState(state) {
    if (scoreEl) scoreEl.textContent = "SCORE " + state.score;
    if (livesEl) livesEl.textContent = "LIVES " + state.lives;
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
    toolbar.append(restartBtn);

    scoreEl = document.createElement("span");
    scoreEl.textContent = "SCORE 0";
    livesEl = document.createElement("span");
    livesEl.textContent = "LIVES 3";
    const spacer = document.createElement("span");
    spacer.className = "spacer";
    statusbar.append(scoreEl, spacer, livesEl);

    win = await mountWindow({
      app: APP_ID,
      title: TITLE,
      singleton: true,
      minimized: true,
      isolated: true,
      styles: [shellSheet],
      minWidth: 360,
      minHeight: 360,
      width: 640,
      height: 480,
      body: wrapper,
    });

    restartBtn.addEventListener("click", () => game?.restart());

    host = makeWindowedHost({ root: area, win, pointerEvents: "auto" });
  }

  return { show, hide, isVisible, onQuit };
}
