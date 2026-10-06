// Chomp wallpaper entry. Fullscreen takeover; visible windows form the
// maze walls and dragging them mid-game reshapes the playfield.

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

  function start() {
    if (game) return;
    host = ToyShell.makeWallpaperHost({
      id: "chomp",
      painter: new URL("./chomp-worker.ts", import.meta.url),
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
