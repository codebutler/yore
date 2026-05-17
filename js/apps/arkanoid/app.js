// Arkanoid windowed entry. No desktop windows to use as bricks — the
// game generates its own brick grid inside the cb-window.

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { buildToyShell, makeWindowedHost } from '../_toy-shell.js';
import { createGame } from './game.js';

const TITLE = 'Arkanoid';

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
  if (!game) {
    game = createGame(host, { bricks: true, onState: applyState });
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
  scoreEl = null;
  pauseBtn = null;
  mountPromise = null;
}

function applyState(state) {
  if (scoreEl) scoreEl.textContent = 'SCORE ' + state.score;
  if (pauseBtn) {
    pauseBtn.textContent =
      state.phase === 'gameover' ? 'New Game' :
      state.paused ? 'Resume' : 'Pause';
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
  toolbar.append(restartBtn, pauseBtn);

  scoreEl = document.createElement('span');
  scoreEl.textContent = 'SCORE 0';
  statusbar.appendChild(scoreEl);

  win = await mountApp({
    app: 'arkanoid-app',
    title: TITLE,
    minimized: true,
    minWidth: 360,
    minHeight: 320,
    body: wrapper,
  });
  if (!win.style.width)  win.style.width  = '640px';
  if (!win.style.height) win.style.height = '480px';

  restartBtn.addEventListener('click', () => game?.restart());
  pauseBtn.addEventListener('click', () => game?.togglePause());

  host = makeWindowedHost({ id: 'arkanoid-app', root: area, win, pointerEvents: 'auto' });
}
