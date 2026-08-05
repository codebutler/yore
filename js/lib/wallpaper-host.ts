// Wallpaper/screensaver host — DOM-free interface (#627)
// -------
// Wallpaper and screensaver apps run on the desktop grid canvas (a full-screen
// background layer) via registerLayer(). This module provides a DOM-free seam
// adapting registerLayer to app-facing types so apps never name canvas, theme
// objects, or keyboard/pointer events directly.
//
// Architecture:
// - registerWallpaper(name, handlers) → Dispose
//   Wraps the global registerLayer() call with a layerFn that:
//   - Captures raw GridDrawState (ctx, theme, etc. from canvas-grid.ts)
//   - Converts them to DOM-free opaque handles + typed samples
//   - Calls back into the app's handler with the shaped payloads
//
// - App provides: onDraw, onKey?, onPointer?
//   - onDraw(surface: CanvasSurface, geom: WallpaperGeom, now, dt)
//   - onKey(sample: KeySample) → boolean (consume the key?)
//   - onPointer(sample: PointerSample) → void
//
// The module owns:
// - Raw canvas binding (internal to dom.ts: not exported)
// - Event listener registration (capture-phase for Escape/keys)
// - Theme/grid metadata
// - Pointer stream wiring (live-binding to the grid canvas element)
//
// Wallpaper lifecycle:
//   start() → registerWallpaper(…) records {onDraw, …}
//   canvas-grid.ts calls registered layer ~60fps → onDraw fires
//   Esc/keys come in through global keyboard handler
//   Pointer events come in through live stream on the grid canvas
//   stop() → unregister handler + dispose listeners

import { createCanvas, type CanvasSurface } from "../../sdk/platform/canvas.ts";
import { keySampleFrom, type KeySample, type PointerSample, type Dispose } from "../../sdk/platform/dom.ts";
import { registerLayer } from "../canvas-grid.ts";
import { pushHandler } from "../keyboard.ts";
import { getObstacleRects } from "../desktop-obstacles.ts";

export interface WallpaperGeom {
  readonly W: number;
  readonly H: number;
  readonly CELL: number;
  readonly cols: number;
  readonly rows: number;
  readonly oY: number; // vertical scroll offset (blueprint grid)
  readonly now: number; // wall-clock time (ms)
  readonly dt: number; // frame delta (seconds)
  readonly theme: Record<string, any>; // grid theme colors (RGB arrays)
}

export interface WallpaperHandlers {
  /** Draw frame: render to surface at geometry. */
  onDraw(surface: CanvasSurface, geom: WallpaperGeom): void;
  /** Keyboard input. Return true to consume; false passes to next handler. */
  onKey?(sample: KeySample): boolean;
  /** Pointer input (optional; not all wallpapers need it). */
  onPointer?(sample: PointerSample): void;
}

/** Register a wallpaper/screensaver app to run on the grid canvas. Returns
 *  a dispose fn that unregisters the wallpaper and tears down listeners. */
export function registerWallpaper(name: string, handlers: WallpaperHandlers): Dispose {
  // One canvas surface shared across all frames for this wallpaper.
  const surface = createCanvas();
  surface.el.style("position", "fixed");
  surface.el.style("inset", "0");
  surface.el.style("width", "100vw");
  surface.el.style("height", "100vh");
  surface.el.style("z-index", "9999"); // below desktop chrome, above grid
  surface.el.style("pointer-events", "none");

  // Append to body (where registerLayer's own grid canvas sits).
  const gridEl = document.getElementById("grid");
  if (gridEl && gridEl.parentNode === document.body) {
    document.body.insertBefore(surface.el.raw, gridEl);
  } else {
    document.body.appendChild(surface.el.raw);
  }

  // Unregister layer callback.
  const unregisterLayer = registerLayer(({ W, H, CELL, cols, rows, oY, now, dt, theme }) => {
    const box = surface.fitBackingToClientBox();
    const geom: WallpaperGeom = { W, H, CELL, cols, rows, oY, now, dt, theme };
    handlers.onDraw(surface, geom);
  });

  // Global keyboard handler (app-specific keys, e.g. Escape to stop).
  // Convert raw KeyboardEvent to KeySample so the app stays DOM-free.
  const unregisterKey = handlers.onKey
    ? pushHandler(name, (e: KeyboardEvent) => {
        const sample = keySampleFrom(e, e.type === "keydown" ? "down" : "up");
        return handlers.onKey?.(sample) ?? false;
      })
    : () => {
        /* no-op */
      };

  // Pointer stream on the grid canvas (wallpaper side only; doesn't consume pointers
  // that hit windows/dock via the .hits() guard).
  const gridCanvas = document.getElementById("grid") as HTMLCanvasElement | null;
  let unregisterPointer: Dispose | null = null;
  if (gridCanvas && handlers.onPointer) {
    const onPointerDown = (e: PointerEvent) => {
      const sample = pointerSampleFromEvent(e, "down");
      if (!sample.hits(".yore-window, yore-taskbar, yore-desktop-icon")) {
        handlers.onPointer?.(sample);
      }
    };
    const onPointerMove = (e: PointerEvent) => {
      const sample = pointerSampleFromEvent(e, "move");
      if (!sample.hits(".yore-window, yore-taskbar, yore-desktop-icon")) {
        handlers.onPointer?.(sample);
      }
    };
    const onPointerUp = (e: PointerEvent) => {
      const sample = pointerSampleFromEvent(e, "up");
      if (!sample.hits(".yore-window, yore-taskbar, yore-desktop-icon")) {
        handlers.onPointer?.(sample);
      }
    };
    const onContextMenu = (e: PointerEvent | MouseEvent) => {
      const sample = pointerSampleFromEvent(e as PointerEvent, "contextmenu");
      if (!sample.hits(".yore-window, yore-taskbar, yore-desktop-icon")) {
        handlers.onPointer?.(sample);
      }
    };
    gridCanvas.addEventListener("pointerdown", onPointerDown, true);
    gridCanvas.addEventListener("pointermove", onPointerMove, true);
    gridCanvas.addEventListener("pointerup", onPointerUp, true);
    gridCanvas.addEventListener("contextmenu", onContextMenu, true);
    unregisterPointer = () => {
      gridCanvas.removeEventListener("pointerdown", onPointerDown, true);
      gridCanvas.removeEventListener("pointermove", onPointerMove, true);
      gridCanvas.removeEventListener("pointerup", onPointerUp, true);
      gridCanvas.removeEventListener("contextmenu", onContextMenu, true);
    };
  }

  return () => {
    unregisterLayer();
    unregisterKey();
    unregisterPointer?.();
    surface.el.raw.remove();
  };
}

// Convert a raw PointerEvent to a PointerSample typed structure.
// This lives here to avoid importing platform types in the wallpaper app code directly.
function pointerSampleFromEvent(
  e: PointerEvent,
  kind: "down" | "move" | "up" | "contextmenu"
): PointerSample {
  const pointerType =
    e.pointerType === "touch" || e.pointerType === "pen" ? e.pointerType : "mouse";
  return {
    kind,
    pointerId: e.pointerId ?? -1,
    button: e.button,
    clientX: e.clientX,
    clientY: e.clientY,
    shift: e.shiftKey,
    alt: e.altKey,
    pointerType,
    preventDefault: () => e.preventDefault(),
    consume: () => {
      e.preventDefault();
      e.stopPropagation();
    },
    hits: (sel) => e.composedPath().some((n) => n instanceof Element && n.matches(sel)),
  };
}
