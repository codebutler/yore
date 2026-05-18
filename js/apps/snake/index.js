// Snake wallpaper entry. Launched from /System/Toys or the wallpaper
// picker — fullscreen takeover where visible windows count as walls.
// The game logic lives in ./game.js; this file just builds the
// fullscreen host and bridges start/stop/isActive to it.

import { makeWallpaperHost } from '../lib/toy-shell.js';
import { createGame } from './game.js';

let host = null;
let game = null;

export function start(clickX = null, clickY = null) {
  if (game) return;
  host = makeWallpaperHost({ id: 'snake' });
  host.requestQuit = stop;
  game = createGame(host, { clickX, clickY });
}

export function stop() {
  if (!game) return;
  game.destroy();
  game = null;
  if (host) { host.teardown(); host = null; }
}

export function isActive() { return game !== null; }
