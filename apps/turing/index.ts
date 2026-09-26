// Turing wallpaper entry. Reaction-diffusion patterns flow around
// visible windows. Click open desktop to seed; 1-5 to switch preset.

import { makeWallpaperHost } from "../../sdk/lib/toy-shell.ts";
import { createGame } from "./game.ts";
import type { ToyHost } from "../../sdk/lib/toy-shell/internal/types.ts";

export function create() {
  let host: ToyHost | null = null;
  let game: ReturnType<typeof createGame> | null = null;

  function start() {
    if (game) return;
    host = makeWallpaperHost({ id: "turing", profile: "blit" });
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
