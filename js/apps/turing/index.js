// Turing wallpaper entry. Reaction-diffusion patterns flow around
// visible windows. Click open desktop to seed; 1-5 to switch preset.

import { makeWallpaperHost } from "../../lib/toy-shell.js";
import { createGame } from "./game.js";

export function create() {
  let host = null;
  let game = null;

  function start() {
    if (game) return;
    host = makeWallpaperHost({ id: "turing" });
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
