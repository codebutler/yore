// Chomp wallpaper entry. Fullscreen takeover; visible windows form the
// maze walls and dragging them mid-game reshapes the playfield.

import { makeWallpaperHost } from "../../lib/toy-shell.ts";
import { createGame } from "./game.ts";

export function create() {
  let host: { requestQuit?: any; teardown: any; canvas?: HTMLCanvasElement; isWindowed?: any; ctx?: any; getWidth?: any; getHeight?: any; onResize?: any; getObstacleRects?: any; getObstacleCellSet?: ((cell: any, selectors: any) => Set<unknown>) | ((cell: any, selectors: any) => Set<unknown>); fillObstacleMask?: ((buf: any, cell: any, cols: any, rows: any, selectors: any) => void) | ((buf: any, cell: any, cols: any, rows: any, selectors: any) => void); registerKeyHandler?: any; addPointerListener?: ((type: any, fn: any, opts: any) => () => void) | ((type: any, fn: any, opts: any) => () => void); isDark?: any; onQuit?: ((fn: any) => void) | ((fn: any) => void); } = null;
  let game: { destroy: any; restart?: () => void; togglePause?: () => void; } = null;

  function start() {
    if (game) return;
    host = makeWallpaperHost({ id: "chomp" });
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
