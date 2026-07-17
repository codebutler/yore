// Shared scaffolding for the 7 toy games (Snake, Arkanoid, Chomp, Invaders,
// Mines, Turing, Walls). Each game has two launch surfaces:
//
//   - Wallpaper mode — fullscreen takeover, desktop windows act as
//     obstacles, global keyboard via pushHandler. Started from /System/Toys
//     or the wallpaper picker.
//   - App mode — runs inside a cb-window, no desktop obstacles, scoped
//     keyboard. Lives in /Apps/Games/Beta.
//
// Every game's pure game logic is parameterized by a "host" describing the
// surface: where to draw, how big the playfield is, what counts as an
// obstacle, how to register keys, what theme to use. This module builds
// the two flavours of host so each game's createGame(host) function stays
// agnostic.
//
// Host shape:
//   isWindowed          — true in app mode, false in wallpaper mode. Games
//                         check this to skip drawing on-canvas score panels
//                         when the surrounding cb-window provides a real
//                         toolbar/statusbar instead. Game-over/pause
//                         modals stay on-canvas in both modes — they're a
//                         play-area concern, not chrome.
//   canvas              — HTMLCanvasElement, sized + DPR-scaled, ready to draw on
//   ctx                 — 2d context (transform already accounts for DPR)
//   getWidth()          — playfield width in CSS px
//   getHeight()         — playfield height in CSS px
//   onResize(fn)        — register a fn that fires when playfield size changes
//   getObstacleRects(selectors?)
//                       — array of {el, left, top, right, bottom}. Empty in
//                         app mode (no desktop obstacles when windowed).
//   getObstacleCellSet(cell, selectors?)
//                       — Set<"x,y">. Empty in app mode.
//   fillObstacleMask(buf, cell, cols, rows, selectors?)
//                       — fills with zeroes in app mode.
//   registerKeyHandler(name, fn)
//                       — returns unregister thunk. Wallpaper uses the
//                         global pushHandler; app mode wires through the
//                         window's setKeyHandler so focus owns the keys.
//   addPointerListener(type, fn, opts?)
//                       — type is 'mousemove' | 'mousedown' | 'click' |
//                         'contextmenu' etc. Wallpaper attaches to window /
//                         document; app mode attaches to the canvas itself.
//                         Returns an unregister thunk.
//   isDark()            — light/dark mode detection (same in both modes)
//   onQuit(fn)          — register a thunk to run on host teardown
//                         (game's own cleanup goes here)
//   teardown()          — called by the host owner (wallpaper stop / app
//                         quit) to flush listeners & remove the canvas

import { pushHandler } from "../keyboard.js";
import { getObstacleRects, getObstacleCellSet, fillObstacleMask } from "../desktop-obstacles.ts";
import { getProc } from "../app-registry.js";
import { importCss } from "../css-import.js";
const shellCss = await importCss(import.meta.url, "./toy-shell.css");

let cssInstalled = false;
function ensureShellCss() {
  if (cssInstalled) return;
  document.adoptedStyleSheets.push(shellCss);
  cssInstalled = true;
}

// Builds the windowed-game DOM scaffold: a flex column wrapper containing
// cb-toolbar, .toy-area (the canvas host), and cb-statusbar. Callers
// populate the toolbar/statusbar with per-game widgets and pass
// `area` into makeWindowedHost as the canvas root.
//
// Returns { wrapper, toolbar, area, statusbar } — wrapper goes into
// mountWindow({ body }), area goes into makeWindowedHost({ root: area, ... }).
export function buildToyShell() {
  ensureShellCss();
  const wrapper = document.createElement("div");
  wrapper.className = "toy-shell";
  const toolbar = document.createElement("cb-toolbar");
  toolbar.className = "toy-toolbar";
  const area = document.createElement("div");
  area.className = "toy-area";
  const statusbar = document.createElement("cb-statusbar");
  statusbar.className = "toy-statusbar";
  wrapper.append(toolbar, area, statusbar);
  return { wrapper, toolbar, area, statusbar };
}

function isDark() {
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

// ── Wallpaper host ─────────────────────────────────────────────────────
// Fullscreen canvas appended to <body>. The canvas itself is
// pointer-events:none by default so windows underneath stay draggable —
// games that need raw mouse input (Arkanoid) listen at the window level
// and filter targets themselves.
export function makeWallpaperHost({
  id,
  pointerEvents = "none",
}: {
  id: string;
  pointerEvents?: string;
}) {
  const proc = getProc(id);
  const canvas = document.createElement("canvas");
  canvas.id = id + "-canvas";
  canvas.style.cssText = `position:fixed;inset:0;width:100vw;height:100vh;z-index:10000;pointer-events:${pointerEvents}`;
  document.body.appendChild(canvas);

  let dpr = window.devicePixelRatio || 1;
  let ctx = canvas.getContext("2d");
  function sizeCanvas() {
    dpr = window.devicePixelRatio || 1;
    canvas.width = window.innerWidth * dpr;
    canvas.height = window.innerHeight * dpr;
    ctx = canvas.getContext("2d");
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  sizeCanvas();

  // Each listener goes through proc.* so killApp(id) catches it even
  // when host.teardown() never runs. Cooperative path: stop() →
  // teardown() → cleanups fire (each cleanup also unregisters from the
  // record). Both paths are idempotent.
  const cleanups: { (): void; (): void; (): void }[] = [];
  const resizeCbs: (() => void)[] = [];
  const onResize = () => {
    sizeCanvas();
    for (const fn of resizeCbs) fn();
  };
  cleanups.push(proc.addListener(window, "resize", onResize));

  const host = {
    canvas,
    isWindowed: false,
    get ctx() {
      return ctx;
    },
    getWidth() {
      return window.innerWidth;
    },
    getHeight() {
      return window.innerHeight;
    },
    onResize(fn: () => void) {
      resizeCbs.push(fn);
    },
    getObstacleRects(selectors: string[]) {
      return getObstacleRects(selectors);
    },
    getObstacleCellSet(cell: number, selectors: string[]) {
      return getObstacleCellSet(cell, selectors);
    },
    fillObstacleMask(
      buf: number[] | Uint8Array<ArrayBuffer>,
      cell: number,
      cols: number,
      rows: number,
      selectors: string[],
    ) {
      fillObstacleMask(buf, cell, cols, rows, selectors);
    },
    registerKeyHandler(name: string, fn: (e: KeyboardEvent) => boolean | void) {
      const off = pushHandler(name, fn);
      cleanups.push(off);
      return off;
    },
    addPointerListener(
      type: string,
      fn: (e: Event) => void,
      opts?: boolean | AddEventListenerOptions,
    ) {
      const target = type === "click" || type === "contextmenu" ? document : window;
      const off = proc.addListener(target, type, fn, opts);
      cleanups.push(off);
      return off;
    },
    isDark,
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
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
    },
  };
  return host;
}

// ── Windowed host ──────────────────────────────────────────────────────
// Canvas fills a cb-window's body. Sized via ResizeObserver so resizing
// the window resizes the playfield. No desktop obstacles (the games
// would otherwise see their own window as a wall).
//
// Caller (the per-app entry point) handles cb-window mounting; this just
// wires the canvas + DPR + listeners onto a provided root + win element.
export function makeWindowedHost({
  root,
  win,
  pointerEvents = "auto",
}: {
  root: { appendChild: (el: Node) => void };
  win: { setKeyHandler: (fn: ((e: KeyboardEvent) => void) | null) => void };
  pointerEvents?: string;
}) {
  const canvas = document.createElement("canvas");
  canvas.style.cssText = `position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:${pointerEvents}`;
  root.appendChild(canvas);

  let dpr = window.devicePixelRatio || 1;
  let widthCss = 0;
  let heightCss = 0;
  let ctx = canvas.getContext("2d");
  function sizeCanvas() {
    dpr = window.devicePixelRatio || 1;
    const r = canvas.getBoundingClientRect();
    widthCss = Math.max(1, Math.round(r.width));
    heightCss = Math.max(1, Math.round(r.height));
    canvas.width = widthCss * dpr;
    canvas.height = heightCss * dpr;
    ctx = canvas.getContext("2d");
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  sizeCanvas();

  const cleanups: { (): void; (): void; (): void }[] = [];
  const resizeCbs: (() => void)[] = [];
  const ro = new ResizeObserver(() => {
    const prevW = widthCss,
      prevH = heightCss;
    sizeCanvas();
    if (widthCss !== prevW || heightCss !== prevH) {
      for (const fn of resizeCbs) fn();
    }
  });
  ro.observe(canvas);
  cleanups.push(() => ro.disconnect());

  const host = {
    canvas,
    isWindowed: true,
    get ctx() {
      return ctx;
    },
    getWidth() {
      return widthCss;
    },
    getHeight() {
      return heightCss;
    },
    onResize(fn: () => void) {
      resizeCbs.push(fn);
    },
    // No desktop obstacles in windowed mode: empty array / empty set /
    // zeroed mask. Games keep their obstacle-aware code paths but they
    // become no-ops here, so the same draw/update functions work.
    getObstacleRects() {
      return [];
    },
    getObstacleCellSet() {
      return new Set();
    },
    fillObstacleMask(buf: number[]) {
      buf.fill(0);
    },
    registerKeyHandler(name: string, fn: (e: KeyboardEvent) => boolean | void) {
      // cb-window's setKeyHandler auto-pushes/pops on focus, so the
      // game's keys only fire when the window is active.
      win.setKeyHandler(fn);
      const off = () => {
        win.setKeyHandler(null);
      };
      cleanups.push(off);
      return off;
    },
    addPointerListener(
      type: string,
      fn: (e: Event) => void,
      opts?: boolean | AddEventListenerOptions,
    ) {
      // Scope to the canvas, not document — clicks on the window chrome
      // (titlebar, resize handle) go to cb-window and not the game.
      canvas.addEventListener(type, fn, opts);
      const off = () => canvas.removeEventListener(type, fn, opts);
      cleanups.push(off);
      return off;
    },
    isDark,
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
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
    },
  };
  return host;
}
