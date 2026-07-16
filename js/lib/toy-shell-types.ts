// Type-only declarations for the toy-shell frame (js/lib/toy-shell.js) and
// the shared shape of each toy game's `./game.js` module. No runtime code —
// every export here is an `interface`/`type`, so importing this module is
// free under any tsconfig (root, drivers, nodom) and can never desync the
// boot graph. Same posture as js/emscripten-types.ts (#612).
//
// toy-shell.js itself is untyped .js (the shared frame — see its header
// comment for the authoritative "Host shape" contract these types mirror)
// and stays that way; each of the 8 toy-game `app.ts` drivers
// (js/apps/{snake,chomp,invaders,arkanoid,asteroids,mines,walls,tetris}/app.ts)
// imports it once and casts the module namespace to `ToyShellModule` at the
// seam, rather than re-declaring these shapes per app.
//
// Each game's own `./game.js` stays .js (nodom pure logic), so `createGame`'s
// inferred signature is too loose to rely on directly — `CreateGameFn` /
// `ToyGameHandle` / `ToyGameState` give app.ts a structural contract for the
// createGame(host, opts) → { destroy, restart, togglePause? } shape every
// game shares, cast at the same import seam.

/** One obstacle rect as returned by `Host.getObstacleRects()`
 * (js/desktop-obstacles.js). */
export interface ObstacleRect {
  el: Element;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The "host" object toy-shell.js builds for a game (see toy-shell.js's
 * top-of-file "Host shape" comment — this interface mirrors it exactly).
 * Both `makeWallpaperHost` and `makeWindowedHost` return this shape; the
 * windowed variant's obstacle queries are always empty. */
export interface ToyHost {
  readonly canvas: HTMLCanvasElement;
  readonly isWindowed: boolean;
  readonly ctx: CanvasRenderingContext2D;
  getWidth(): number;
  getHeight(): number;
  onResize(fn: () => void): void;
  getObstacleRects(selectors?: string[]): ObstacleRect[];
  getObstacleCellSet(cell: number, selectors?: string[]): Set<string>;
  fillObstacleMask(
    buf: Uint8Array,
    cell: number,
    cols: number,
    rows: number,
    selectors?: string[],
  ): void;
  registerKeyHandler(name: string, fn: (e: KeyboardEvent) => boolean | void): () => void;
  addPointerListener(
    type: string,
    fn: (e: Event) => void,
    opts?: AddEventListenerOptions | boolean,
  ): () => void;
  isDark(): boolean;
  onQuit(fn: () => void): void;
  teardown(): void;
  // Set by the app/wallpaper entry after the host is built — the game calls
  // this (via `host.requestQuit?.()`) on Escape/quit-key so it doesn't need
  // to know whether it's running windowed or wallpaper.
  requestQuit?: () => void;
}

/** `buildToyShell()`'s DOM scaffold — a flex column of toolbar/area/
 * statusbar the app entry populates and passes to `makeWindowedHost`. */
export interface ToyShellDOM {
  wrapper: HTMLDivElement;
  toolbar: HTMLElement; // <cb-toolbar>, a plain (unregistered) tag
  area: HTMLDivElement;
  statusbar: HTMLElement; // <cb-statusbar>
}

export interface MakeWallpaperHostOpts {
  id: string;
  pointerEvents?: string;
}

export interface MakeWindowedHostOpts {
  root: HTMLElement;
  win: HTMLElement;
  pointerEvents?: string;
}

/** The typed shape of js/lib/toy-shell.js, cast once at each app.ts's
 * import seam (`import * as ToyShellRaw ...; const ToyShell = ToyShellRaw as
 * unknown as ToyShellModule;`). */
export interface ToyShellModule {
  buildToyShell(): ToyShellDOM;
  makeWallpaperHost(opts: MakeWallpaperHostOpts): ToyHost;
  makeWindowedHost(opts: MakeWindowedHostOpts): ToyHost;
}

/** Union of every field any toy game's `onState` callback publishes.
 * Each game only ever sets the subset it cares about — app.ts's applyState
 * reads a handful of these per game, structurally, same as the classic
 * .js code did. */
export interface ToyGameState {
  score?: number;
  total?: number;
  lives?: number;
  level?: number;
  lines?: number;
  phase?: string;
  paused?: boolean;
  dead?: boolean;
  remaining?: number;
  seconds?: number;
  coveragePct?: number;
  targetPct?: number;
  direction?: "v" | "h";
}

/** The object every game's `createGame()` returns. `togglePause` and
 * `toggleDirection` are optional — not every game exposes them (Invaders/
 * Mines have no pause; Walls alone has direction toggling). */
export interface ToyGameHandle {
  destroy(): void;
  restart(): void;
  togglePause?(): void;
  toggleDirection?(): void;
}

export interface CreateGameOpts {
  onState?: (state: ToyGameState) => void;
  bricks?: boolean;
  clickX?: number | null;
  clickY?: number | null;
}

/** The typed shape of a game module's `createGame` export, cast at the
 * app.ts import seam the same way as `ToyShellModule`. */
export type CreateGameFn = (host: ToyHost, opts?: CreateGameOpts) => ToyGameHandle;
