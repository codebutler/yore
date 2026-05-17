// Invaders windowed entry. No walls; bullets and bombs travel freely
// between the player and the alien fleet.

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { makeWindowedHost } from '../_toy-shell.js';
import { createGame } from './game.js';

const TITLE = 'Invaders';

let win = null;
let host = null;
let game = null;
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
    game = createGame(host);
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
  mountPromise = null;
}

function ensureMounted() {
  if (!mountPromise) mountPromise = mountWindow();
  return mountPromise;
}

async function mountWindow() {
  const root = document.createElement('div');
  root.style.cssText =
    'position:relative;width:100%;height:100%;overflow:hidden;background:transparent;';

  win = await mountApp({
    app: 'invaders-app',
    title: TITLE,
    minimized: true,
    minWidth: 360,
    minHeight: 320,
    body: root,
  });
  if (!win.style.width)  win.style.width  = '640px';
  if (!win.style.height) win.style.height = '480px';

  host = makeWindowedHost({ id: 'invaders-app', root, win, pointerEvents: 'auto' });
}
