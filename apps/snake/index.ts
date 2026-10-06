// Snake wallpaper entry. Launched from /System/Toys or the wallpaper
// picker — fullscreen takeover where visible windows count as walls.
// The game logic lives in ./game.js; this file just builds the
// fullscreen host and bridges start/stop/isActive to it.

import * as ToyShellRaw from "../../sdk/lib/toy-shell.ts";
import type {
  ToyGameHandle,
  ToyHost,
  ToyShellModule,
} from "../../sdk/lib/toy-shell/internal/types.ts";
import { createGame } from "./game.ts";

const ToyShell = ToyShellRaw as unknown as ToyShellModule;

export function create() {
  let host: ToyHost | null = null;
  let game: ToyGameHandle | null = null;

  function start(clickX: number | null = null, clickY: number | null = null) {
    if (game) return;
    host = ToyShell.makeWallpaperHost({
      id: "snake",
      painter: new URL("./snake-worker.ts", import.meta.url),
    });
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
