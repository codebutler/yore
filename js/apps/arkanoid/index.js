// Arkanoid wallpaper entry. Fullscreen takeover; visible windows act as
// bricks and get nudged/collapsed on hit. Game logic in ./game.js.

import { makeWallpaperHost } from '../lib/toy-shell.js';
import { createGame } from './game.js';

let host = null;
let game = null;

export function start() {
  if (game) return;
  host = makeWallpaperHost({ id: 'arkanoid' });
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
