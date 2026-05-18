// Invaders wallpaper entry. Visible windows form fleet walls + bullet
// cover; player marches a fleet down toward the dock area.

import { makeWallpaperHost } from '../lib/toy-shell.js';
import { createGame } from './game.js';

let host = null;
let game = null;

export function start() {
  if (game) return;
  host = makeWallpaperHost({ id: 'invaders' });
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
