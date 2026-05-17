// Walls windowed entry. Bare interior — balls bounce in the rectangle
// of the cb-window with no external obstacles, just locked-walls and
// captured territory.

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { buildToyShell, makeWindowedHost } from '../_toy-shell.js';
import { createGame } from './game.js';

const TITLE = 'Walls';

let win = null;
let host = null;
let game = null;
let levelEl = null;
let coverageEl = null;
let livesEl = null;
let dirBtn = null;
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
  levelEl = coverageEl = livesEl = dirBtn = null;
  mountPromise = null;
}

function applyState(state) {
  if (levelEl) levelEl.textContent = 'LV ' + state.level;
  if (coverageEl) coverageEl.textContent = state.coveragePct + '% / ' + state.targetPct + '%';
  if (livesEl) livesEl.textContent = 'LIVES ' + state.lives;
  if (dirBtn) dirBtn.textContent = state.direction === 'v' ? 'DIR ↕' : 'DIR ↔';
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
  dirBtn = document.createElement('button');
  dirBtn.className = 'cb-toolbar-btn';
  dirBtn.title = 'Toggle wall direction (Space)';
  dirBtn.textContent = 'DIR ↕';
  toolbar.append(restartBtn, dirBtn);

  levelEl = document.createElement('span');
  levelEl.textContent = 'LV 1';
  coverageEl = document.createElement('span');
  coverageEl.textContent = '0% / 75%';
  livesEl = document.createElement('span');
  livesEl.textContent = 'LIVES 3';
  const spacer = document.createElement('span');
  spacer.className = 'spacer';
  statusbar.append(levelEl, coverageEl, spacer, livesEl);

  win = await mountApp({
    app: 'walls-app',
    title: TITLE,
    minimized: true,
    minWidth: 360,
    minHeight: 320,
    body: wrapper,
  });
  if (!win.style.width)  win.style.width  = '640px';
  if (!win.style.height) win.style.height = '480px';

  restartBtn.addEventListener('click', () => game?.restart());
  dirBtn.addEventListener('click', () => game?.toggleDirection());

  host = makeWindowedHost({ id: 'walls-app', root: area, win, pointerEvents: 'auto' });
}
