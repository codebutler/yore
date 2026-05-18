// Mines wallpaper entry. Visible windows mask cells out of the
// minefield. Right-click to flag; capture-phase listeners preempt the
// desktop's context menu.

import { makeWallpaperHost } from '../lib/toy-shell.js';
import { createGame } from './game.js';

let host = null;
let game = null;

export function start() {
  if (game) return;
  host = makeWallpaperHost({ id: 'mines' });
  host.requestQuit = stop;
  game = createGame(host);
}

export function stop() {
  if (!game) return;
  game.destroy();
  game = null;
  if (host) { host.teardown(); host = null; }
}

export function isActive() { return game !== null; }
