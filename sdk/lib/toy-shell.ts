import type { DesktopObstacleKind } from "../system/wallpaper.ts";
export type { ToyHost } from "./toy-shell/internal/types.ts";
// Shared scaffolding for the 8 toy games (Serpent, Arkanoid, Chomp, Invaders,
// Mines, Turing, Tetris, Asteroids, Walls). Each game has two launch surfaces:
//
//   - Wallpaper mode — fullscreen takeover, desktop windows act as
//     obstacles, global keyboard via pushHandler. Started from /System/Toys
//     or the wallpaper picker.
//   - App mode — runs inside a yore-window, no desktop obstacles, scoped
//     keyboard. Lives in /Apps/Games/Beta.
//
// Every game's pure game logic is parameterized by a "host" describing the
// surface: where to draw, how big the playfield is, what counts as an
// obstacle, how to register keys, what theme to use. This module builds
// the two flavours of host so each game's createGame(host) function stays
// agnostic.
//
// #627 Phase 3 §2 — ToyHost v2, DOM-free. This file itself is PROGRAM-layer
// (composes platform/toolkit APIs — its own source names no DOM type; see
// scripts/check-toyshell-dom.mjs), not a platform module, and every hand-out
// it gives a game is opaque: `paint(frame)` (the game's painter worker
// draws the frame) and a `ToySurface` (pixel blits, never the element), `KeySample`s (never `KeyboardEvent`), `ToyClick`s
// (never a `PointerEvent`), plain `Rect`s (no `.el` — no game reads
// the obstacle as an element). The remaining TypeScript toy games use this
// contract; Serpent now lives in a Wrench project.
//
// Host shape:
//   isWindowed          — true in app mode, false in wallpaper mode. Games
//                         check this to skip drawing on-canvas score panels
//                         when the surrounding yore-window provides a real
//                         toolbar/statusbar instead. Game-over/pause
//                         modals stay on-canvas in both modes — they're a
//                         play-area concern, not chrome.
//   paint(frame)        — posts the game's plain-JSON frame to its painter
//                         worker (the `painter` the host was made with),
//                         which draws it with a Painter, and asks for a Paint.
//   surface             — ToySurface: pixel blits, setBacking() and
//                         clientRect(), for a game that draws pixels (Turing).
//                         Never the element or a drawing context.
//   getWidth()          — playfield width in CSS px
//   getHeight()         — playfield height in CSS px
//   onResize(fn)        — register a fn that fires when playfield size changes
//   getObstacleRects(kinds?)
//                       — array of Rect (left/top/right/bottom/width/
//                         height). Empty in app mode (no desktop obstacles
//                         when windowed).
//   getObstacleCellSet(cell, kinds?)
//                       — Set<"x,y">. Empty in app mode.
//   fillObstacleMask(buf, cell, cols, rows, kinds?)
//                       — fills with zeroes in app mode.
//   registerKeyHandler(name, fn)
//                       — fn receives a KeySample, returns a Dispose.
//                         Wallpaper uses the global pushHandler; app mode
//                         wires through the window's activation-scoped key
//                         route so focus owns the keys.
//   onClick(fn)         — a primary-button click on the game; fn returns
//                         true to keep it from the desktop. Returns a Dispose.
//   isDark()            — light/dark mode detection (same in both modes)
//   onQuit(fn)          — register a thunk to run on host teardown
//                         (game's own cleanup goes here)
//   teardown()          — called by the host owner (wallpaper stop / app
//                         quit) to flush listeners & remove the canvas

import type { Dispose, KeySample } from "../platform/input.ts";
import {
  accentColor,
  Box,
  Canvas,
  foregroundColor,
  StatusBar,
  Toolbar,
  type WindowKeySample,
} from "../gui/toolkit.ts";
import { blitCanvasPixels, canvasPainterWorker } from "../gui/canvas-surface.ts";
import type { JsonValue } from "../std/json-value.ts";
import { mountDesktopLayer } from "../system/wallpaper/internal/desktop-layer.ts";
import { prefersDark } from "../gui/color-scheme.ts";
import { pushHandler } from "../system/keyboard.ts";
import {
  getObstacleRects,
  getObstacleCellSet,
  fillObstacleMask,
  punchObstacle,
} from "../system/wallpaper/internal/desktop-obstacles.ts";
import type {
  ToyClick,
  ToyHost,
  ToySurface,
  ToyShellFrame,
  ObstacleRect,
  MakeWallpaperHostOpts,
  MakeWindowedHostOpts,
} from "./toy-shell/internal/types.ts";
import { widgetKernel } from "../gui/internal/widget-kernel-access.ts";
import { nextFrame } from "../gui/environment.ts";

// Builds the windowed-game scaffold as ordinary YoreUI widgets. Callers
// populate the toolbar/statusbar with widgets and pass `area` into
// makeWindowedHost as the one existing native-canvas ownership boundary.
export function buildToyShell(): ToyShellFrame {
  const wrapper = new Box().flexCol().wFull().h("100%").minH(0);
  const toolbar = new Toolbar();
  const area = new Box().relative().grow().minH(0).clip();
  const statusbar = new StatusBar()
    .gap(12)
    .borderTop(accentColor(0.25))
    .background(accentColor(0.05))
    .foreground(foregroundColor(0.85));
  wrapper.child(toolbar).child(area).child(statusbar);
  return { wrapper, toolbar, area, statusbar };
}

// A game draws on its host's canvas through its painter worker (`paint`
// posts a frame and asks for a Paint) or, drawing pixels, through the blits
// of the surface it is handed (sdk/gui/canvas-surface.ts).
function surfaceOf(canvas: Canvas): ToySurface {
  return {
    blitPixels: (data, x, y, dirty) => {
      blitCanvasPixels(canvas, data, x, y, dirty);
    },
    setBacking: (width, height) => void canvas.backing(width, height),
    clientRect: () => canvas.measure(),
  };
}

/** The game's painter worker on `canvas`, as the host's `paint`: post the
 *  frame, ask for a Paint (a frame posted before the surface attaches is
 *  drawn by the Paint the attach asks for). */
function painterOf(canvas: Canvas, url: URL | undefined): (frame: JsonValue) => void {
  if (!url) return () => {};
  const worker = canvasPainterWorker(canvas, url);
  return (frame) => {
    worker.post(frame);
    canvas.refresh();
  };
}

/** The playfield's size in CSS pixels, before any visual transform (a
 *  window's open animation scales it). */
function boxOf(canvas: Canvas): { width: number; height: number } {
  const { width, height } = canvas.measureLayout();
  return { width, height };
}

function toObstacle(r: {
  id: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
}): ObstacleRect {
  return {
    id: r.id,
    left: r.left,
    top: r.top,
    right: r.right,
    bottom: r.bottom,
    width: r.right - r.left,
    height: r.bottom - r.top,
  };
}

// ── Wallpaper host ─────────────────────────────────────────────────────
// Fullscreen canvas on the wallpaper layer. The layer is
// pointer-events:none by default so windows underneath stay draggable —
// toys that need raw pointer input (Arkanoid) opt into pointerEvents:"auto"
// when constructing their host.
export function makeWallpaperHost({
  id,
  pointerEvents = "none",
  painter,
}: MakeWallpaperHostOpts): ToyHost {
  const canvas = new Canvas()
    .controlId(id + "-canvas")
    .widthSizing("fill")
    .heightSizing("fill");
  // Behind the windows, leaving their pointer input alone unless requested.
  const layer = mountDesktopLayer(canvas, {
    kind: "wallpaper",
    pointer: pointerEvents,
  });
  const surface = surfaceOf(canvas);
  const paint = painterOf(canvas, painter);

  let box = boxOf(canvas);

  // Cooperative path: stop() → teardown() → retained mount/listeners dispose.
  const cleanups: Dispose[] = [];
  const resizeCbs: (() => void)[] = [];
  canvas.onResize(({ id: from, width, height }) => {
    if (from !== canvas.id) return;
    box = { width, height };
    for (const fn of resizeCbs) fn();
  });

  const host: ToyHost = {
    surface,
    paint,
    frame: (fn) => nextFrame(canvas, fn),
    isWindowed: false,
    getWidth() {
      return box.width;
    },
    getHeight() {
      return box.height;
    },
    onResize(fn: () => void) {
      resizeCbs.push(fn);
    },
    getObstacleRects(kinds?: readonly DesktopObstacleKind[]): ObstacleRect[] {
      return getObstacleRects(kinds).map(toObstacle);
    },
    punchObstacle(id: string, dx: number, dy: number) {
      punchObstacle(id, dx, dy);
    },
    getObstacleCellSet(cell: number, kinds?: readonly DesktopObstacleKind[]) {
      return getObstacleCellSet(cell, kinds);
    },
    fillObstacleMask(
      buf: Uint8Array | number[],
      cell: number,
      cols: number,
      rows: number,
      kinds?: readonly DesktopObstacleKind[],
    ) {
      fillObstacleMask(buf, cell, cols, rows, kinds);
    },
    registerKeyHandler(
      name: string,
      fn: ((k: KeySample) => boolean) | ((k: KeySample) => void),
    ): Dispose {
      const off = pushHandler(name, (e) => {
        const result = fn(e);
        return typeof result === "boolean" ? result : undefined;
      });
      cleanups.push(off);
      return off;
    },
    onClick(fn: ((click: ToyClick) => boolean) | ((click: ToyClick) => void)): Dispose {
      // The fullscreen canvas lets desktop windows receive pointers. The host
      // action feed hears the actual click before its target does.
      const pointerActions = widgetKernel(canvas).requireEnvironment().services.pointerAction;
      if (!pointerActions) throw new Error("Desktop pointer actions are unavailable");
      const off = pointerActions.subscribe((event) => {
        if (event.phase !== "click" || event.button !== 0) return;
        if (fn({ x: event.x, y: event.y })) return "consume";
        return undefined;
      });
      cleanups.push(off);
      return off;
    },
    isDark: () => prefersDark(widgetKernel(canvas).requireEnvironment()),
    onQuit(fn: () => void) {
      cleanups.push(fn);
    },
    teardown() {
      for (const fn of cleanups.splice(0)) {
        try {
          fn();
        } catch (e) {
          console.error("[toy-shell] cleanup threw:", e);
        }
      }
      layer.dispose();
    },
  };
  return host;
}

// ── Windowed host ──────────────────────────────────────────────────────
// Canvas fills a yore-window's body. Sized via the platform observer so resizing
// the window resizes the playfield. No desktop obstacles (the games
// would otherwise see their own window as a wall).
//
// Caller (the per-app entry point) handles yore-window mounting; this just
// wires the canvas + DPR + listeners onto the `area` widget buildToyShell()
// handed out, plus the semantic window that owns the host.
export function makeWindowedHost({
  area,
  win,
  pointerEvents = "auto",
  painter,
}: MakeWindowedHostOpts): ToyHost {
  const canvas = new Canvas().absolute().inset().wFull().hFull().pointerEvents(pointerEvents);
  area.child(canvas);
  const surface = surfaceOf(canvas);
  const paint = painterOf(canvas, painter);

  let box = boxOf(canvas);

  const cleanups: Dispose[] = [];
  const resizeCbs: (() => void)[] = [];
  canvas.onResize(({ id: from, width, height }) => {
    if (from !== canvas.id) return;
    if (width === box.width && height === box.height) return;
    box = { width, height };
    for (const fn of resizeCbs) fn();
  });

  const host: ToyHost = {
    surface,
    paint,
    frame: (fn) => nextFrame(canvas, fn),
    isWindowed: true,
    getWidth() {
      return box.width;
    },
    getHeight() {
      return box.height;
    },
    onResize(fn: () => void) {
      resizeCbs.push(fn);
    },
    // No desktop obstacles in windowed mode: empty array / empty set /
    // zeroed mask. Games keep their obstacle-aware code paths but they
    // become no-ops here, so the same draw/update functions work.
    getObstacleRects(): ObstacleRect[] {
      return [];
    },
    punchObstacle() {
      // No desktop obstacles in windowed mode: nothing to punch.
    },
    getObstacleCellSet() {
      return new Set<string>();
    },
    fillObstacleMask(buf: Uint8Array | number[]) {
      buf.fill(0);
    },
    registerKeyHandler(
      _name: string,
      fn: ((k: KeySample) => boolean) | ((k: KeySample) => void),
    ): Dispose {
      // The semantic window frame owns activation-scoped key routing. Convert
      // its renderer-neutral key value into the game host's platform sample at
      // this one program/platform seam.
      const handler = (event: WindowKeySample) => {
        const consumed = fn({
          kind: "down",
          key: event.key,
          code: "",
          keyCode: 0,
          location: 0,
          repeat: false,
          shift: event.shift,
          alt: event.alt,
          ctrl: event.ctrl,
          meta: event.meta,
          inText: event.inText,
          composing: false,
          preventDefault: () => {
            event.preventDefault();
          },
          consume: () => {
            event.consume();
          },
        });
        if (consumed) event.consume();
      };
      win.onKey(handler);
      const off = () => win.onKey(null);
      cleanups.push(off);
      return off;
    },
    onClick(fn: ((click: ToyClick) => boolean) | ((click: ToyClick) => void)): Dispose {
      // Scoped to the canvas, not document — clicks on the window chrome
      // (titlebar, resize handle) go to the window frame and not the game.
      let live = true;
      canvas.onClick((click) => {
        if (live && fn({ x: click.x, y: click.y })) return { type: "consume" };
        return undefined;
      });
      return () => {
        live = false;
      };
    },
    isDark: () => prefersDark(widgetKernel(canvas).requireEnvironment()),
    onQuit(fn: () => void) {
      cleanups.push(fn);
    },
    teardown() {
      for (const fn of cleanups.splice(0)) {
        try {
          fn();
        } catch (e) {
          console.error("[toy-shell] cleanup threw:", e);
        }
      }
      canvas.dispose();
    },
  };
  return host;
}
