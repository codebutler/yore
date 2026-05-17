// Arkanoid windowed entry. No desktop windows to use as bricks — the
// game generates its own brick grid inside the cb-window.

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { makeWindowedHost } from '../_toy-shell.js';
import { createGame } from './game.js';

const TITLE = 'Arkanoid';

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
    game = createGame(host, { bricks: true });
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
    app: 'arkanoid-app',
    title: TITLE,
    minimized: true,
    minWidth: 360,
    minHeight: 280,
    body: root,
  });
  if (!win.style.width)  win.style.width  = '640px';
  if (!win.style.height) win.style.height = '480px';

  host = makeWindowedHost({ id: 'arkanoid-app', root, win, pointerEvents: 'auto' });
}
