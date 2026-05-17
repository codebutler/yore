// Tetris windowed entry. Fixed-aspect 10x20 playfield + side panel with
// next/hold previews and a score/level/lines HUD. No wallpaper twin — the
// fixed playfield doesn't translate to a fullscreen-with-window-obstacles
// mode the way Snake/Arkanoid/Mines do.

import styles from './style.css' with { type: 'css' };
document.adoptedStyleSheets.push(styles);

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { makeWindowedHost } from '../_toy-shell.js';
import { createGame } from './game.js';
import * as music from './audio.js';

const TITLE = 'Tetris';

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
  // Kick the synth + soundfont + MIDI load off in the background so
  // hitting the music button feels instant. Best-effort — failures
  // surface only when the user actually toggles music on.
  music.preload().catch(() => { /* logged inside preload */ });
}

export function hide() {
  // Cut music as soon as the user closes/minimizes — game.destroy() also
  // calls music.stop(), but hide() doesn't trigger destroy (windows can
  // come back via showWindowGroup), so without this the theme keeps
  // playing in the background until maybeQuit eventually fires.
  music.stop();
  if (win) hideWindowGroup(win);
}

export function quit() {
  music.stop();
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
    app: 'tetris-app',
    title: TITLE,
    minimized: true,
    minWidth: 320,
    minHeight: 420,
    body: root,
  });
  // 10x20 playfield at ~22px cells + ~140px side panel + window chrome.
  if (!win.style.width)  win.style.width  = '420px';
  if (!win.style.height) win.style.height = '520px';

  host = makeWindowedHost({ id: 'tetris-app', root, win, pointerEvents: 'auto' });
}
