// canvas-surface.ts — a Canvas's surface modes besides painting, for
// TypeScript programs: retained command pictures, pixel blits, persistent Painter artwork,
// the camera surface (Cam), handing the surface to
// a worker (an engine's, or a painter worker) and a live window mirror (the
// taskbar). Each mode claims the canvas's rendering for itself.
//
// This module is not a Wren service, and toolkit.ts does not export it (as
// sdk/gui/desktop.ts and document-history.ts): in Wren every Canvas is a
// Painter canvas — the program's VM worker owns its surface and draws with
// `onPaint`. Retained command pictures use the same drawing transport as
// Painter, including the shared picture worker used by Shape.

import type {
  CanvasCameraSurface,
  CanvasPixels,
  CanvasWorkerTransfer,
} from "../platform/renderer/canvas-values-contract.ts";
import type { PictureCommand } from "../platform/drawing/surfaces.ts";
import type { Pixels } from "./drawing.ts";
import type { CameraFrame } from "../platform/renderer/camera-source-contract.ts";
import type { WidgetId } from "./widget-kernel.ts";
import {
  canvasModes,
  canvasPainting,
  type Canvas,
  type CanvasBlitTarget,
} from "./internal/widgets/canvas.ts";
import type { PainterWorker } from "./internal/widgets/painter-worker.ts";
import { cameraFrameOf, type CameraSource } from "./internal/widgets/camera-source.ts";

export type { CanvasBlitTarget, PainterWorker, PictureCommand };

/**
 * The paint for a `Color` where a renderer value takes a `ThemeColor` (a
 * camera text grid, a document's colour): a theme colour stays its token, an
 * adaptive one its light/dark pair, so it repaints with the accent and mode.
 */
export { colorPaint } from "./internal/widgets/widget.ts";

/** Replaces the canvas's whole retained picture. Commands are drawn by the
 * program's drawing thread, or the desktop's shared picture worker. DOM
 * transfers its surface; other renderers replay the same commands natively.
 * May be set before mount; resize and appearance changes replay the picture.
 * Use Canvas.backing() first to keep a fixed coordinate space. */
export function canvasPicture(canvas: Canvas, commands: readonly PictureCommand[]): void {
  canvasPainting(canvas).picture(commands);
}

/** What a picture canvas shows now, as straight RGBA at its backing's pixel
 * size (a camera snapshot): read by the thread that draws it, after the
 * pictures already given. Rejects before the canvas has drawn. */
export async function readCanvasPicture(canvas: Canvas): Promise<Pixels> {
  const { width, height, data } = await canvasPainting(canvas).read();
  return {
    width,
    height,
    data:
      data instanceof Uint8Array ? data : new Uint8Array(data.buffer, data.byteOffset, data.length),
  };
}

// ── Pixels ───────────────────────────────────────────────────────────────

/** Claims the canvas for pixel blits (an emulator framebuffer, a guest window). */
export function canvasBlitTarget(canvas: Canvas): CanvasBlitTarget {
  return canvasModes(canvas).blitTarget();
}

/** Writes a frame of pixels at `x`,`y` (only the `dirty` rectangle, if given). */
export function blitCanvasPixels(
  canvas: Canvas,
  data: CanvasPixels,
  x: number,
  y: number,
  dirty?: readonly [number, number, number, number],
): void {
  canvasModes(canvas).blitPixels(data, x, y, dirty);
}

/** Claims persistent artwork storage drawn with Painter commands. */
export function claimCanvasDrawing(canvas: Canvas): Canvas {
  return canvasModes(canvas).claimDrawing();
}

/** Resolves after the renderer has allocated the canvas storage. */
export function canvasSurfaceReady(canvas: Canvas): Promise<void> {
  return canvasModes(canvas).whenReady();
}

export { CanvasDrawing, canvasDrawing } from "./internal/canvas-drawing.ts";

/** Claims the canvas for drawing and sampling camera frames (Cam). */
export function canvasCameraSurface(canvas: Canvas): CanvasCameraSurface {
  return canvasModes(canvas).cameraSurface();
}

/** A CameraSource's live picture, for a camera surface to draw. */
export function cameraSourceFrame(source: CameraSource): CameraFrame {
  return cameraFrameOf(source);
}

// ── Workers ──────────────────────────────────────────────────────────────

/**
 * Hands the canvas's surface to a worker of the program's (an engine's): post
 * the returned transfer to it. See `.claude/rules/workers.md` for the commit
 * and frame-callback pair a display-paced worker owes.
 *
 * `context` says what the worker binds: `"offscreen"` (the default) needs a
 * real OffscreenCanvas; `"webgl"` promises the worker only opens WebGL with
 * `openWorkerWebGL` (sdk/lib/webgl.ts), which the native desktop can serve.
 */
export function transferCanvasToWorker(
  canvas: Canvas,
  width: number,
  height: number,
  options: { readonly context?: "offscreen" | "webgl" | "webgl2" } = {},
): CanvasWorkerTransfer {
  return canvasModes(canvas).transferToWorker(width, height, options.context ?? "offscreen");
}

/** The worker that owns this surface finished drawing a frame: the surface's
 *  commit, which lets a compositing renderer resample the picture. A late
 *  report from a worker outliving its unmounted canvas is dropped. */
export function commitCanvasWorkerFrame(canvas: Canvas): void {
  canvasModes(canvas).workerFrameCommitted();
}

/** The frame callback for a worker surface: fires once, at the start of the
 *  display frame after a commit. Forward it to the worker as its cue to draw
 *  the next frame, so the display paces the worker. */
export function onCanvasWorkerFrameDue(canvas: Canvas, handler: () => void): Canvas {
  return canvasModes(canvas).onWorkerFrameDue(handler);
}

/**
 * Runs the canvas's Update and Paint in a module worker of the app's: `url`
 * names a module that registers them with `workerCanvas()`
 * (`sdk/gui/drawing-worker.ts`). The surface goes to that worker and its
 * Painter draws there; the page only paces the frames. Send the worker what
 * to draw with the returned `PainterWorker`'s `post`, then `refresh()`. The
 * worker ends with the canvas.
 *
 * @example
 * ```ts
 * import { Canvas } from "../../sdk/gui/toolkit.ts";
 * import { canvasPainterWorker } from "../../sdk/gui/canvas-surface.ts";
 * const face = new Canvas().w(180).h(180);
 * const worker = canvasPainterWorker(face, new URL("./face-worker.ts", import.meta.url));
 * worker.post(Math.PI / 2);
 * face.refresh();
 * ```
 */
export function canvasPainterWorker(canvas: Canvas, url: URL | string): PainterWorker {
  return canvasModes(canvas).painterWorker(url);
}

// ── Window mirrors ───────────────────────────────────────────────────────

/** Shows a live, scaled picture of another window — a taskbar preview. Pass
 *  `window.frameId()`. Returns the size the picture took (already applied),
 *  or null when the window cannot be mirrored. */
export function mirrorWindowOnCanvas(
  canvas: Canvas,
  frameId: WidgetId,
  maxWidth: number,
  maxHeight: number,
): { width: number; height: number } | null {
  return canvasModes(canvas).mirrorWindow(frameId, maxWidth, maxHeight);
}

/** Releases the mirrored window. */
export function stopCanvasMirror(canvas: Canvas): void {
  canvasModes(canvas).stopMirror();
}
