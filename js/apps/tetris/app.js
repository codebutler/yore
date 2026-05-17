// Tetris windowed entry. Fixed-aspect 10x20 playfield + side panel with
// next/hold previews. No wallpaper twin — the fixed playfield doesn't
// translate to a fullscreen-with-window-obstacles mode the way
// Snake/Arkanoid/Mines do. SCORE/LINES/LEVEL live in cb-statusbar;
// piece previews stay on the canvas side panel.

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { buildToyShell, makeWindowedHost } from '../_toy-shell.js';
import { createGame } from './game.js';
import * as music from './audio.js';

const TITLE = 'Tetris';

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

function findWin() { return document.querySelector(`cb-window[title="${TITLE}"]`); }

export function isVisible() {
  const w = findWin();
  return !!(w && !w.classList.contains('minimized'));
}

export async function show() {
  await ensureMounted();
  showWindowGroup(win);
  if (!game) {
    game = createGame(host, { onState: applyState });
    host.requestQuit = () => hide();
  }
  // Kick the synth + soundfont + MIDI load off in the background so
  // hitting the music button feels instant. Best-effort — failures
  // surface only when the user actually toggles music on.
  music.preload().catch(() => { /* logged inside preload */ });
}

export function hide() {
  // Cut music as soon as the user closes/minimizes — game.destroy() also
  // calls music.dispose(), but hide() doesn't trigger destroy (windows can
  // come back via showWindowGroup), so without this the theme keeps
  // playing in the background until maybeQuit eventually fires.
  music.stop();
  if (win) hideWindowGroup(win);
}

export function quit() {
  music.stop();
  if (musicSyncId) { clearInterval(musicSyncId); musicSyncId = null; }
  if (game) { game.destroy(); game = null; }
  if (host) { host.teardown(); host = null; }
  win = null;
  scoreEl = linesEl = levelEl = pauseBtn = musicBtn = null;
  mountPromise = null;
}

function applyState(state) {
  if (scoreEl) scoreEl.textContent = 'SCORE ' + state.score;
  if (linesEl) linesEl.textContent = 'LINES ' + state.lines;
  if (levelEl) levelEl.textContent = 'LEVEL ' + state.level;
  if (pauseBtn) {
    pauseBtn.textContent =
      state.phase === 'gameover' ? 'New Game' :
      state.phase === 'paused'   ? 'Resume'   :
      'Pause';
  }
}

function ensureMounted() {
  if (!mountPromise) mountPromise = mountWindow();
  return mountPromise;
}

async function mountWindow() {
  const { wrapper, toolbar, area, statusbar } = buildToyShell();

  const restartBtn = document.createElement('button');
  restartBtn.className = 'cb-toolbar-btn';
  restartBtn.textContent = 'New Game';
  restartBtn.title = 'Restart (R)';
  pauseBtn = document.createElement('button');
  pauseBtn.className = 'cb-toolbar-btn';
  pauseBtn.textContent = 'Pause';
  pauseBtn.title = 'Pause (P)';
  musicBtn = document.createElement('button');
  musicBtn.className = 'cb-toolbar-btn cb-toolbar-btn--icon';
  musicBtn.title = 'Music (M)';
  const musicIcon = document.createElement('span');
  musicIcon.className = 'px-icon px-music';
  musicBtn.appendChild(musicIcon);
  toolbar.append(restartBtn, pauseBtn, musicBtn);

  scoreEl = document.createElement('span');
  scoreEl.textContent = 'SCORE 0';
  linesEl = document.createElement('span');
  linesEl.textContent = 'LINES 0';
  levelEl = document.createElement('span');
  levelEl.textContent = 'LEVEL 1';
  statusbar.append(scoreEl, linesEl, levelEl);

  win = await mountApp({
    app: 'tetris-app',
    title: TITLE,
    minimized: true,
    minWidth: 320,
    minHeight: 460,
    body: wrapper,
  });
  // 10x20 playfield at ~22px cells + ~140px side panel + window chrome.
  if (!win.style.width)  win.style.width  = '420px';
  if (!win.style.height) win.style.height = '560px';

  restartBtn.addEventListener('click', () => game?.restart());
  pauseBtn.addEventListener('click', () => game?.togglePause());
  musicBtn.addEventListener('click', () => { music.toggle(); syncMusicBtn(); });

  function syncMusicBtn() {
    if (musicBtn) musicBtn.classList.toggle('is-active', music.isOn());
  }
  // Re-sync periodically so M-key toggles + external player state
  // changes reflect on the button. Cheap enough that polling beats
  // wiring change events.
  musicSyncId = setInterval(syncMusicBtn, 500);
  syncMusicBtn();

  host = makeWindowedHost({ id: 'tetris-app', root: area, win, pointerEvents: 'auto' });
}
