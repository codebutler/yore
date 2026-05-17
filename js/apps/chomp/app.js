// Chomp windowed entry. No walls (empty obstacle set in app mode), so
// the whole window is one open arena.

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { buildToyShell, makeWindowedHost } from '../_toy-shell.js';
import { createGame } from './game.js';

const TITLE = 'Chomp';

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
  scoreEl = null;
  pauseBtn = null;
  mountPromise = null;
}

function applyState(state) {
  if (scoreEl) scoreEl.textContent = state.score + ' / ' + state.total;
  if (pauseBtn) {
    pauseBtn.textContent =
      state.phase === 'won' ? 'Play Again' :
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
  scoreEl.textContent = '0 / 0';
  statusbar.appendChild(scoreEl);

  win = await mountApp({
    app: 'chomp-app',
    title: TITLE,
    minimized: true,
    minWidth: 320,
    minHeight: 280,
    body: wrapper,
  });
  // Game cells are 40px — 640×480 gives a 16×12 playfield.
  if (!win.style.width)  win.style.width  = '640px';
  if (!win.style.height) win.style.height = '480px';

  restartBtn.addEventListener('click', () => game?.restart());
  pauseBtn.addEventListener('click', () => game?.togglePause());

  host = makeWindowedHost({ id: 'chomp-app', root: area, win, pointerEvents: 'none' });
}
