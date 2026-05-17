// Asteroids windowed entry. Vector-style space shooter inside a cb-window —
// no wallpaper twin (the obstacle-avoidance dance that Snake/Arkanoid do
// doesn't translate to free-flying physics).
//
// Mirrors the tetris app shape: mount once, keep host/game across show/hide,
// drop everything on quit.

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { buildToyShell, makeWindowedHost } from '../_toy-shell.js';
import { createGame } from './game.js';

const TITLE = 'Asteroids';

let win = null;
let host = null;
let game = null;
let scoreEl = null;
let livesEl = null;
let levelEl = null;
let pauseBtn = null;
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
}

export function hide() {
  if (win) hideWindowGroup(win);
}

export function quit() {
  if (game) { game.destroy(); game = null; }
  if (host) { host.teardown(); host = null; }
  win = null;
  scoreEl = livesEl = levelEl = pauseBtn = null;
  mountPromise = null;
}

function applyState(state) {
  if (scoreEl) scoreEl.textContent = 'SCORE ' + String(state.score).padStart(5, '0');
  if (livesEl) livesEl.textContent = 'LIVES ' + state.lives;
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
  pauseBtn = document.createElement('button');
  pauseBtn.className = 'cb-toolbar-btn';
  pauseBtn.textContent = 'Pause';
  pauseBtn.title = 'Pause (P)';
  toolbar.append(restartBtn, pauseBtn);

  scoreEl = document.createElement('span');
  scoreEl.textContent = 'SCORE 00000';
  livesEl = document.createElement('span');
  livesEl.textContent = 'LIVES 3';
  levelEl = document.createElement('span');
  levelEl.textContent = 'LEVEL 1';
  const spacer = document.createElement('span');
  spacer.className = 'spacer';
  statusbar.append(scoreEl, livesEl, spacer, levelEl);

  win = await mountApp({
    app: 'asteroids-app',
    title: TITLE,
    minimized: true,
    minWidth: 380,
    minHeight: 360,
    body: wrapper,
  });
  if (!win.style.width)  win.style.width  = '640px';
  if (!win.style.height) win.style.height = '480px';

  restartBtn.addEventListener('click', () => game?.restart());
  pauseBtn.addEventListener('click', () => game?.togglePause());

  host = makeWindowedHost({ id: 'asteroids-app', root: area, win, pointerEvents: 'auto' });
}
