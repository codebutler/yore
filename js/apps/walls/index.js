// Walls wallpaper entry. Visible windows act as solid obstacles for
// growing walls and ball collisions, letting walls lean against window
// edges.

import { makeWallpaperHost } from '../lib/toy-shell.js';
import { createGame } from './game.js';

let host = null;
let game = null;

export function start() {
  if (game) return;
  host = makeWallpaperHost({ id: 'walls' });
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
