// Walls wallpaper entry. Visible windows act as solid obstacles for
// growing walls and ball collisions, letting walls lean against window
// edges.

import { makeWallpaperHost } from "../../sdk/lib/toy-shell.ts";
import type { ToyGameHandle, ToyHost } from "../../sdk/lib/toy-shell/internal/types.ts";
import { createGame } from "./game.ts";

export function create() {
  let host: ToyHost | null = null;
  let game: ToyGameHandle | null = null;

  function start() {
    if (game) return;
    host = makeWallpaperHost({
      id: "walls",
      painter: new URL("./walls-worker.ts", import.meta.url),
    });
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
