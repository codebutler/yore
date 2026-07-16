// Arkanoid wallpaper entry. Fullscreen takeover; visible windows act as
// bricks and get nudged/collapsed on hit. Game logic in ./game.js.

import { ToyGameHandle } from "../../lib/toy-shell-types.ts";
import { ToyHost } from "../../lib/toy-shell-types.ts";
import { makeWallpaperHost } from "../../lib/toy-shell.ts";
import { createGame } from "./game.ts";

export function create() {
  let host: ToyHost = null;
  let game: ToyGameHandle = null;

  function start() {
    if (game) return;
    host = makeWallpaperHost({ id: "arkanoid" });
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
