// Turing wallpaper entry. Reaction-diffusion patterns flow around
// visible windows. Click open desktop to seed; 1-5 to switch preset.

import { makeWallpaperHost } from "../../lib/toy-shell.ts";
import { createGame } from "./game.ts";
import type { ToyHost } from "../../lib/toy-shell-types.ts";

export function create() {
  let host: (ReturnType<typeof makeWallpaperHost> & { requestQuit?: () => void }) | null = null;
  let game: ReturnType<typeof createGame> | null = null;

  function start() {
    if (game) return;
    host = makeWallpaperHost({ id: "turing" });
    host.requestQuit = stop;
    // toy-shell.ts's own `ctx` getter is typed nullable (mid-resize it can be),
    // but createGame's ToyHost contract (shared with the other toy games —
    // js/lib/toy-shell-types.ts) declares it non-null; tetris/walls's app.ts
    // sidesteps this the same way, casting at the toy-shell import seam.
    game = createGame(host as unknown as ToyHost);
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
