// Chomp windowed entry. No walls (empty obstacle set in app mode), so
// the whole window is one open arena.

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { makeWindowedHost } from '../_toy-shell.js';
import { createGame } from './game.js';

const TITLE = 'Chomp';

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
    app: 'chomp-app',
    title: TITLE,
    minimized: true,
    minWidth: 320,
    minHeight: 240,
    body: root,
  });
  // Game cells are 40px — 640×480 gives a 16×12 playfield.
  if (!win.style.width)  win.style.width  = '640px';
  if (!win.style.height) win.style.height = '480px';

  host = makeWindowedHost({ id: 'chomp-app', root, win, pointerEvents: 'none' });
}
