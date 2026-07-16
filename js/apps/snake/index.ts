// Snake wallpaper entry. Launched from /System/Toys or the wallpaper
// picker — fullscreen takeover where visible windows count as walls.
// The game logic lives in ./game.js; this file just builds the
// fullscreen host and bridges start/stop/isActive to it.

import { makeWallpaperHost } from "../../lib/toy-shell.ts";
import { createGame } from "./game.ts";

export function create() {
  let host: (ReturnType<typeof makeWallpaperHost> & { requestQuit?: () => void }) | null = null;
  let game: ReturnType<typeof createGame> | null = null;

  function start(clickX: number | null = null, clickY: number | null = null) {
    if (game) return;
    host = makeWallpaperHost({ id: "snake" });
    host.requestQuit = stop;
    game = createGame(host, { clickX, clickY });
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
