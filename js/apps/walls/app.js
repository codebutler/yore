// Walls windowed entry. Bare interior — balls bounce in the rectangle
// of the cb-window with no external obstacles, just locked-walls and
// captured territory.

import { importCss } from "../../css-import.js";
// The toy-shell layout (.toy-shell flex column + .toy-area canvas host)
// lives in lib/toy-shell.css. toy-shell.js adopts it into the *global*
// document, which doesn't cross into an isolated window's shadow root —
// so adopt it into this window's shadow root too via the manifest `styles`.
const shellSheet = importCss(import.meta.url, "../../lib/toy-shell.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { tooltip } from "../../tooltip.js";
import { buildToyShell, makeWindowedHost } from "../../lib/toy-shell.js";
import { createGame } from "./game.js";

const TITLE = "Walls";
const APP_ID = "walls-app";

export function create() {
  let win = null;
  let host = null;
  let game = null;
  let levelEl = null;
  let coverageEl = null;
  let livesEl = null;
  let dirBtn = null;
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
    levelEl = coverageEl = livesEl = dirBtn = null;
    mountPromise = null;
  }

  function applyState(state) {
    if (levelEl) levelEl.textContent = "LV " + state.level;
    if (coverageEl) coverageEl.textContent = state.coveragePct + "% / " + state.targetPct + "%";
    if (livesEl) livesEl.textContent = "LIVES " + state.lives;
    if (dirBtn) dirBtn.textContent = state.direction === "v" ? "DIR ↕" : "DIR ↔";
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
    dirBtn = document.createElement("button");
    dirBtn.className = "cb-toolbar-btn";
    tooltip(dirBtn, "Toggle wall direction (Space)");
    dirBtn.textContent = "DIR ↕";
    toolbar.append(restartBtn, dirBtn);

    levelEl = document.createElement("span");
    levelEl.textContent = "LV 1";
    coverageEl = document.createElement("span");
    coverageEl.textContent = "0% / 75%";
    livesEl = document.createElement("span");
    livesEl.textContent = "LIVES 3";
    const spacer = document.createElement("span");
    spacer.className = "spacer";
    statusbar.append(levelEl, coverageEl, spacer, livesEl);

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
    dirBtn.addEventListener("click", () => game?.toggleDirection());

    host = makeWindowedHost({ root: area, win, pointerEvents: "auto" });
  }

  return { show, hide, isVisible, onQuit };
}
