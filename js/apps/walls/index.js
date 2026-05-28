// Walls wallpaper entry. Visible windows act as solid obstacles for
// growing walls and ball collisions, letting walls lean against window
// edges.

import { makeWallpaperHost } from "../../lib/toy-shell.js";
import { createGame } from "./game.js";

export function create() {
  let host = null;
  let game = null;

  function start() {
    if (game) return;
    host = makeWallpaperHost({ id: "walls" });
    host.requestQuit = stop;
    game = createGame(host);
  }

  function stop() {
    if (!game) return;
    game.destroy();
    game = null;
    if (host) {
      host.teardown();
      host = null;
    }
  }

  function isActive() {
    return game !== null;
  }

  return { start, stop, isActive };
}
