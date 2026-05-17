// Invaders windowed entry. No walls; bullets and bombs travel freely
// between the player and the alien fleet.

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { buildToyShell, makeWindowedHost } from '../_toy-shell.js';
import { createGame } from './game.js';

const TITLE = 'Invaders';

let win = null;
let host = null;
let game = null;
let scoreEl = null;
let livesEl = null;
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
  livesEl = null;
  mountPromise = null;
}

function applyState(state) {
  if (scoreEl) scoreEl.textContent = 'SCORE ' + state.score;
  if (livesEl) livesEl.textContent = 'LIVES ' + state.lives;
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
  toolbar.append(restartBtn);

  scoreEl = document.createElement('span');
  scoreEl.textContent = 'SCORE 0';
  livesEl = document.createElement('span');
  livesEl.textContent = 'LIVES 3';
  const spacer = document.createElement('span');
  spacer.className = 'spacer';
  statusbar.append(scoreEl, spacer, livesEl);

  win = await mountApp({
    app: 'invaders-app',
    title: TITLE,
    minimized: true,
    minWidth: 360,
    minHeight: 360,
    body: wrapper,
  });
  if (!win.style.width)  win.style.width  = '640px';
  if (!win.style.height) win.style.height = '480px';

  restartBtn.addEventListener('click', () => game?.restart());

  host = makeWindowedHost({ id: 'invaders-app', root: area, win, pointerEvents: 'auto' });
}
