// Tetris windowed entry. Fixed-aspect 10x20 playfield + side panel with
// next/hold previews. No wallpaper twin — the fixed playfield doesn't
// translate to a fullscreen-with-window-obstacles mode the way
// Snake/Arkanoid/Mines do. SCORE/LINES/LEVEL live in cb-statusbar;
// piece previews stay on the canvas side panel.

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { buildToyShell, makeWindowedHost } from "../../lib/toy-shell.js";
import { importCss } from "../../css-import.js";
import { createGame } from "./game.js";
import * as music from "./audio.js";
import { applyIconMaskStyle } from "../../lib/pc-ui-recipes/icon.js";

// The window is isolated (shadow-DOM), so the global `.toy-shell` layout CSS
// that buildToyShell adopts into `document` doesn't reach the shadow root.
// Adopt the same sheet into the root via the `styles` manifest field —
// importCss is per-URL cached, so this shares the one sheet, no duplication.
const shellStyleSheet = importCss(import.meta.url, "../../lib/toy-shell.css");

const TITLE = "Tetris";
const APP_ID = "tetris-app";

export function create() {
  let win = null;
  let host = null;
  let game = null;
  let scoreEl = null;
  let linesEl = null;
  let levelEl = null;
  let pauseBtn = null;
  let musicBtn = null;
  let musicSyncId = null;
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
    // Kick the synth + soundfont + MIDI load off in the background so
    // hitting the music button feels instant. Best-effort — failures
    // surface only when the user actually toggles music on.
    music.preload().catch(() => {
      /* logged inside preload */
    });
  }

  function hide() {
    // Cut music as soon as the user closes/minimizes — game.destroy() also
    // calls music.dispose(), but hide() doesn't trigger destroy (windows can
    // come back via showWindowGroup), so without this the theme keeps
    // playing in the background until maybeQuit eventually fires.
    music.stop();
    if (win) hideWindowGroup(win);
  }

  function onQuit() {
    music.stop();
    if (musicSyncId) {
      clearInterval(musicSyncId);
      musicSyncId = null;
    }
    if (game) {
      game.destroy();
      game = null;
    }
    if (host) {
      host.teardown();
      host = null;
    }
    win = null;
    scoreEl = linesEl = levelEl = pauseBtn = musicBtn = null;
    mountPromise = null;
  }

  function applyState(state) {
    if (scoreEl) scoreEl.textContent = "SCORE " + state.score;
    if (linesEl) linesEl.textContent = "LINES " + state.lines;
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
    restartBtn.title = "Restart (R)";
    pauseBtn = document.createElement("button");
    pauseBtn.className = "cb-toolbar-btn";
    pauseBtn.textContent = "Pause";
    pauseBtn.title = "Pause (P)";
    musicBtn = document.createElement("button");
    musicBtn.className = "cb-toolbar-btn cb-toolbar-btn--icon";
    musicBtn.title = "Music (M)";
    const musicIcon = document.createElement("span");
    applyIconMaskStyle(musicIcon, "music");
    musicBtn.appendChild(musicIcon);
    toolbar.append(restartBtn, pauseBtn, musicBtn);

    scoreEl = document.createElement("span");
    scoreEl.textContent = "SCORE 0";
    linesEl = document.createElement("span");
    linesEl.textContent = "LINES 0";
    levelEl = document.createElement("span");
    levelEl.textContent = "LEVEL 1";
    statusbar.append(scoreEl, linesEl, levelEl);

    win = await mountWindow({
      app: APP_ID,
      title: TITLE,
      singleton: true,
      minimized: true,
      isolated: true,
      styles: [shellStyleSheet],
      minWidth: 320,
      minHeight: 460,
      width: 420,
      height: 560,
      body: wrapper,
    });
    // 10x20 playfield at ~22px cells + ~140px side panel + window chrome.

    restartBtn.addEventListener("click", () => game?.restart());
    pauseBtn.addEventListener("click", () => game?.togglePause());
    musicBtn.addEventListener("click", () => {
      music.toggle();
      syncMusicBtn();
    });

    function syncMusicBtn() {
      if (musicBtn) musicBtn.classList.toggle("is-active", music.isOn());
    }
    // Re-sync periodically so M-key toggles + external player state
    // changes reflect on the button. Cheap enough that polling beats
    // wiring change events.
    musicSyncId = setInterval(syncMusicBtn, 500);
    syncMusicBtn();

    host = makeWindowedHost({ root: area, win, pointerEvents: "auto" });
  }

  return { show, hide, isVisible, onQuit };
}
