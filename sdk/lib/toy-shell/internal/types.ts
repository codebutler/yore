import type { DesktopObstacleKind } from "../../../system/wallpaper.ts";
// Type-only declarations for the toy-shell frame (sdk/lib/toy-shell.ts) and
// the shared shape of each toy game's `./game.ts` module. No runtime code —
// every export here is an `interface`/`type` imported `type`-only from
// sdk/platform, so importing this module is free under any tsconfig (root,
// drivers, nodom) and can never desync the boot graph. Same posture as
// sdk/lib/emscripten/internal/emscripten-types.ts (#612).
//
// #627 Phase 3 §2 — ToyHost v2. toy-shell.ts is DOM-free (composes
// HTMLElement/platform/toolkit; its own file names no DOM type), so this module's
// shapes are DOM-free too: a canvas hand-out is a `ToySurface` (never
// `HTMLCanvasElement`/a 2D context you'd get from one), key/pointer
// callbacks carry `KeySample`/`PointerSample` (never `KeyboardEvent`/
// `PointerEvent`), and an obstacle is a plain `Rect` (no `.el` — the survey
// backing the design doc found no consumer that needs the element itself).
// The remaining TypeScript toy games use this contract; Serpent now lives
// in a Wrench project.
//
// Each game's own `./game.ts` stays pure nodom logic, so `createGame`'s
// inferred signature is too loose to rely on directly — `CreateGameFn` /
// `ToyGameHandle` / `ToyGameState` give app.ts a structural contract for the
// createGame(host, opts) → { destroy, restart, togglePause? } shape every
// game shares.

import type { CanvasPixels } from "../../../platform/renderer/canvas-values-contract.ts";
import type { JsonValue } from "../../../std/json-value.ts";
import type { KeySample, Dispose } from "../../../platform/input.ts";
import type { Rect } from "../../../platform/renderer/types.ts";
import type { Box, StatusBar, Toolbar, Window } from "../../../gui/toolkit.ts";

/** Where a click on a toy game landed, in page pixels. */
export interface ToyClick {
  readonly x: number;
  readonly y: number;
}

/** A desktop obstacle as the toy-shell host hands it out: a plain `Rect` (the
 *  DOM-free `left/top/right/bottom/width/height`, no `.el`) PLUS a stable `id`
 *  string so a game can correlate the SAME obstacle across frames without ever
 *  holding the element — chomp keys its per-window pellet-rebalancing map on it.
 *  The id is the DOM-free replacement for the old `el: Element` identity; a game
 *  that only needs bounds (mines/invaders wall tests) types against `Rect`. */
export interface ObstacleRect extends Rect {
  readonly id: string;
}

/** The "host" a toy game is built against (see toy-shell.ts's top-of-file
 *  "Host shape" comment — this interface mirrors it exactly). Both
 *  `makeWallpaperHost` and `makeWindowedHost` return this shape; the
 *  windowed variant's obstacle queries are always empty. */
/** What a toy game blits pixels through, when it draws pixels rather than a
 *  picture (Turing): its own backing size and the pixels. */
export interface ToySurface {
  blitPixels(
    data: CanvasPixels,
    x: number,
    y: number,
    dirty?: readonly [number, number, number, number],
  ): void;
  /** Draws at a fixed width × height pixels, scaled to the playfield. */
  setBacking(width: number, height: number): void;
  /** Where the playfield is on the screen (mapping a pointer into it). */
  clientRect(): Rect;
}

export interface ToyHost {
  /** Pixel blits and the playfield's rectangle. Never the canvas element or
   *  a native drawing context. */
  readonly surface: ToySurface;
  /** Shows a frame: posts it to the game's painter worker (the host's
   *  `painter`), which draws it with a Painter, and asks for a Paint. The
   *  frame is the game's own plain-JSON snapshot of what to draw. */
  paint(frame: JsonValue): void;
  /** Calls `fn` once at the next display frame (the host's clock, so a game
   *  loop runs on every host); returns a function that cancels it. */
  frame(fn: (time: number) => void): () => void;
  readonly isWindowed: boolean;
  getWidth(): number;
  getHeight(): number;
  onResize(fn: () => void): void;
  getObstacleRects(kinds?: readonly DesktopObstacleKind[]): ObstacleRect[];
  /** Punch the obstacle with this id (collapse + nudge its window cluster by
   *  dx/dy) — the DOM-owning reaction to a game hitting a real desktop
   *  window. No-op on the windowed host (there are no desktop obstacles
   *  there). See sdk/system/wallpaper/internal/desktop-obstacles.ts's `punchObstacle`. */
  punchObstacle(id: string, dx: number, dy: number): void;
  getObstacleCellSet(cell: number, kinds?: readonly DesktopObstacleKind[]): Set<string>;
  fillObstacleMask(
    buf: Uint8Array | number[],
    cell: number,
    cols: number,
    rows: number,
    kinds?: readonly DesktopObstacleKind[],
  ): void;
  registerKeyHandler(name: string, fn: (k: KeySample) => boolean | undefined): Dispose;
  /** A primary-button click on the game, where it landed in page pixels.
   *  The handler returns true when the game used the click, which keeps it
   *  from the desktop under a wallpaper. */
  onClick(handler: (click: ToyClick) => boolean | undefined): Dispose;
  isDark(): boolean;
  onQuit(fn: () => void): void;
  teardown(): void;
  // Set by the app/wallpaper entry after the host is built — the game calls
  // this (via `host.requestQuit?.()`) on Escape/quit-key so it doesn't need
  // to know whether it's running windowed or wallpaper.
  requestQuit?: () => void;
}

/** `buildToyShell()`'s YoreUI scaffold. The app composes only Widgets; the
 *  shared host privately owns the canvas attachment. */
export interface ToyShellFrame {
  wrapper: Box;
  toolbar: Toolbar;
  area: Box;
  statusbar: StatusBar;
}

export interface MakeWallpaperHostOpts {
  id: string;
  pointerEvents?: "auto" | "none";
  /** The game's painter worker module, which draws the frames `paint` posts
   *  (none: the game blits pixels). */
  painter?: URL;
}

export interface MakeWindowedHostOpts {
  area: Box;
  /** The semantic application window that owns the playfield. */
  win: Window;
  pointerEvents?: "auto" | "none";
  /** The game's painter worker module (see MakeWallpaperHostOpts). */
  painter?: URL;
}

/** The typed shape of sdk/lib/toy-shell.ts. Real exports now (toy-shell.ts is
 *  a genuinely typed module, not the classic untyped .js this once mirrored
 *  via an `as unknown as` cast at each app.ts's import seam) — kept here
 *  anyway as the single structural reference the game-shape types below sit
 *  next to, and so a consumer can still type its own local binding against
 *  it without re-deriving the shape from toy-shell.ts's implementation. */
export interface ToyShellModule {
  buildToyShell(): ToyShellFrame;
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
