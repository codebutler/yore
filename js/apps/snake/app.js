// Snake windowed-app entry. Lives in /Apps/Games. Mounts a cb-window
// whose body is a canvas, runs the same game logic from ./game.js but
// with no desktop-window obstacles (the windowed host's obstacle
// queries return empty).
//
// Game state is per-window: opening the windowed Snake doesn't disturb
// the wallpaper-mode game and vice versa (separate host + separate
// createGame instance).

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { buildToyShell, makeWindowedHost } from '../_toy-shell.js';
import { createGame } from './game.js';

const TITLE = 'Snake';

let win = null;
let host = null;
let game = null;
let scoreEl = null;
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
  if (!game) startGame();
}

export function hide() {
  if (win) hideWindowGroup(win);
}

export function quit() {
  if (game) { game.destroy(); game = null; }
  if (host) { host.teardown(); host = null; }
  win = null;
  scoreEl = null;
  pauseBtn = null;
  mountPromise = null;
}

function applyState(state) {
  if (scoreEl) scoreEl.textContent = 'SCORE ' + state.score;
  if (pauseBtn) {
    pauseBtn.textContent = state.dead ? 'New Game' : state.paused ? 'Resume' : 'Pause';
  }
}

function startGame() {
  game = createGame(host, { onState: applyState });
  host.requestQuit = () => hide();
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
  toolbar.append(restartBtn, pauseBtn);

  scoreEl = document.createElement('span');
  scoreEl.textContent = 'SCORE 0';
  statusbar.appendChild(scoreEl);

  win = await mountApp({
    app: 'snake-app',
    title: TITLE,
    minimized: true,
    minWidth: 320,
    minHeight: 280,
    body: wrapper,
  });
  // Default size: roomy enough for a fun playfield without dominating
  // the desktop. Eric's grid has 10px cells, so 640×480 = 64×48 cells.
  if (!win.style.width)  win.style.width  = '640px';
  if (!win.style.height) win.style.height = '480px';

  restartBtn.addEventListener('click', () => game?.restart());
  pauseBtn.addEventListener('click', () => game?.togglePause());

  host = makeWindowedHost({ id: 'snake-app', root: area, win, pointerEvents: 'none' });
}
