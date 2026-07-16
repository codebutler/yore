// Snake wallpaper entry. Launched from /System/Toys or the wallpaper
// picker — fullscreen takeover where visible windows count as walls.
// The game logic lives in ./game.js; this file just builds the
// fullscreen host and bridges start/stop/isActive to it.

import { makeWallpaperHost } from "../../lib/toy-shell.ts";
import { createGame } from "./game.ts";

export function create() {
  let host: { requestQuit?: any; teardown: any; canvas?: HTMLCanvasElement; isWindowed?: any; ctx?: any; getWidth?: any; getHeight?: any; onResize?: any; getObstacleRects?: ((selectors: any) => { el: Element; left: number; top: number; right: number; bottom: number; }[]) | ((selectors: any) => { el: Element; left: number; top: number; right: number; bottom: number; }[]); getObstacleCellSet?: any; fillObstacleMask?: ((buf: any, cell: any, cols: any, rows: any, selectors: any) => void) | ((buf: any, cell: any, cols: any, rows: any, selectors: any) => void); registerKeyHandler?: any; addPointerListener?: ((type: any, fn: any, opts: any) => () => void) | ((type: any, fn: any, opts: any) => () => void); isDark?: any; onQuit?: ((fn: any) => void) | ((fn: any) => void); } = null;
  let game: { destroy: any; restart?: () => void; togglePause?: () => void; } = null;

  function start(clickX = null, clickY = null) {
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
