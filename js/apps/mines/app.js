// Mines windowed entry. Solid minefield filling the window.

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { buildToyShell, makeWindowedHost } from '../lib/toy-shell.js';
import { createGame } from './game.js';

const TITLE = 'Mines';

let win = null;
let host = null;
let game = null;
let mineCountEl = null;
let timerEl = null;
let stateEl = null;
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
  mineCountEl = null;
  timerEl = null;
  stateEl = null;
  mountPromise = null;
}

function applyState(state) {
  if (mineCountEl) {
    const v = mineCountEl.querySelector('.mines-stat-val');
    if (v) v.textContent = String(state.remaining).padStart(3, '0');
  }
  if (timerEl) {
    const v = timerEl.querySelector('.mines-stat-val');
    if (v) v.textContent = String(state.seconds).padStart(3, '0');
  }
  if (stateEl) {
    stateEl.textContent =
      state.phase === 'won'  ? 'CLEARED' :
      state.phase === 'lost' ? 'BOOM'    :
      '';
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
  toolbar.append(restartBtn);

  mineCountEl = document.createElement('span');
  mineCountEl.className = 'mines-stat';
  const mineIcon = document.createElement('span');
  mineIcon.className = 'px-icon px-bomb';
  const mineVal = document.createElement('span');
  mineVal.className = 'mines-stat-val';
  mineVal.textContent = '000';
  mineCountEl.append(mineIcon, ' ', mineVal);
  timerEl = document.createElement('span');
  timerEl.className = 'mines-stat';
  const clockIcon = document.createElement('span');
  clockIcon.className = 'px-icon px-clock';
  const timerVal = document.createElement('span');
  timerVal.className = 'mines-stat-val';
  timerVal.textContent = '000';
  timerEl.append(clockIcon, ' ', timerVal);
  stateEl = document.createElement('span');
  stateEl.textContent = '';
  const spacer = document.createElement('span');
  spacer.className = 'spacer';
  statusbar.append(mineCountEl, timerEl, spacer, stateEl);

  win = await mountApp({
    app: 'mines-app',
    title: TITLE,
    minimized: true,
    minWidth: 360,
    minHeight: 320,
    body: wrapper,
  });
  // 40px game cells — 640×480 gives 16×12 = 192 cells (~23 mines).
  if (!win.style.width)  win.style.width  = '640px';
  if (!win.style.height) win.style.height = '480px';

  restartBtn.addEventListener('click', () => game?.restart());

  host = makeWindowedHost({ root: area, win, pointerEvents: 'auto' });
}
