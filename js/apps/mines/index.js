// Mines wallpaper entry. Visible windows mask cells out of the
// minefield. Right-click to flag; capture-phase listeners preempt the
// desktop's context menu.

import { makeWallpaperHost } from "../../lib/toy-shell.js";
import { createGame } from "./game.js";

export function create() {
  let host = null;
  let game = null;

  function start() {
    if (game) return;
    host = makeWallpaperHost({ id: "mines" });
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
