// canvas-surface.ts — a Canvas's surface modes besides painting, for
// TypeScript programs: a retained scene of primitives, pixel blits, the pixel
// editor (Sketchbook), a borrowed CanvasKit surface (Brush), the camera
// surface (Cam), handing the surface to a worker
// (an engine's, or a painter worker), a live window mirror (the taskbar), and
// the reads a scene is sized with. Each mode claims the canvas's rendering
// for itself.
//
// This module is not a Wren service, and toolkit.ts does not export it (as
// sdk/gui/desktop.ts and document-history.ts): in Wren every Canvas is a
// Painter canvas — the program's VM worker owns its surface and draws with
// `onPaint` — so none of these modes could run there. Retained scenes are on
// their way out: G5 ports their callers to `onPaint`/Painter and deletes
// `canvasScene`, `bindCanvasScene` and `lcdDeviceScene` (Eric, 2026-10-01).

import type { ReadSignal } from "../std/signal.ts";
import type { CanvasClientBox, CanvasPrimitive } from "../platform/renderer/types.ts";
import type {
  CanvasCameraSurface,
  CanvasKitSurfaceReceipt,
  CanvasPixelEditor,
  CanvasPixels,
  CanvasWorkerTransfer,
} from "../platform/renderer/canvas-values-contract.ts";
import type { CameraFrame } from "../platform/renderer/camera-source-contract.ts";
import type { WidgetId } from "./widget-kernel.ts";
import { canvasModes, type Canvas, type CanvasBlitTarget } from "./internal/widgets/canvas.ts";
import type { PainterWorker } from "./internal/widgets/painter-worker.ts";
import type { LcdDevice } from "./internal/widgets/lcd-device.ts";
import { cameraFrameOf, type CameraSource } from "./internal/widgets/camera-source.ts";

export type { CanvasBlitTarget, CanvasKitSurfaceReceipt, PainterWorker };

/**
 * The paint for a `Color` in a retained scene (a primitive's fill or
 * stroke): a theme colour stays its token, an adaptive one its light/dark
 * pair, so the scene repaints with the accent and mode. Scenes retire with
 * G5, and this with them.
 */
export { colorPaint } from "./internal/widgets/widget.ts";

// ── Retained scenes (retired by G5) ──────────────────────────────────────

/** Shows a retained scene of primitives, sized `width`×`height` (the
 *  canvas's backing size by default). */
export function canvasScene(
  canvas: Canvas,
  primitives: readonly CanvasPrimitive[],
  width?: number,
  height?: number,
): Canvas {
  return canvasModes(canvas).scene(primitives, width, height);
}

/** Follows a signal with the scene's primitives. */
export function bindCanvasScene(
  canvas: Canvas,
  primitives: ReadSignal<readonly CanvasPrimitive[]>,
): Canvas {
  return canvasModes(canvas).bindScene(primitives);
}

/** A scene's resolution: its backing pixels ("fixed") or the device's. */
export function canvasResolution(canvas: Canvas, value: "fixed" | "device"): Canvas {
  return canvasModes(canvas).resolution(value);
}

/** Shows a scene of primitives on an LcdDevice's screen. */
export function lcdDeviceScene(
  device: LcdDevice,
  primitives: readonly CanvasPrimitive[],
): LcdDevice {
  canvasScene(device.screen(), primitives);
  return device;
}

/** How wide `text` draws in the UI, mono or display face, for laying out a scene. */
export function canvasMeasureText(
  canvas: Canvas,
  text: string,
  size: number,
  family?: "ui" | "mono" | "display",
  weight?: "normal" | "bold" | number,
): number {
  return canvasModes(canvas).measureText(text, size, family, weight);
}

/** The canvas's laid-out size and the device pixel ratio. */
export function canvasClientBox(canvas: Canvas): CanvasClientBox {
  return canvasModes(canvas).clientBox();
}

/** The device pixel ratio the canvas is shown at. */
export function canvasDpr(canvas: Canvas): number {
  return canvasModes(canvas).dpr();
}

/** Sizes the backing to the laid-out box and returns it. */
export function fitCanvasBacking(canvas: Canvas): CanvasClientBox {
  return canvasModes(canvas).fitBackingToClientBox();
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

/** Claims the canvas for a renderer-owned pixel editor (Brush's strokes and fills). */
export function canvasPixelEditor(canvas: Canvas): CanvasPixelEditor {
  return canvasModes(canvas).pixelEditor();
}

/**
 * Claims the canvas for a real CanvasKit surface (Brush's strokes). Call it
 * before the canvas mounts, so the renderer creates the surface with the
 * canvas; await the canvas's `whenReady()` before borrowing it.
 */
export function claimCanvasSkia(canvas: Canvas): Canvas {
  return canvasModes(canvas).claimSkia();
}

/** Resolves once the renderer has realized the canvas's surface (a claimed
 *  CanvasKit surface is created asynchronously); borrow after it. */
export function canvasSurfaceReady(canvas: Canvas): Promise<void> {
  return canvasModes(canvas).whenReady();
}

/**
 * Borrows the host-owned CanvasKit surface for this mounted generation. The
 * host owns the surface; the caller deletes every Paint/Image/Path it makes,
 * and borrows again after every resize (`receipt.current()` turns false).
 */
export function canvasSkiaSurface(canvas: Canvas): CanvasKitSurfaceReceipt {
  return canvasModes(canvas).skiaSurface();
}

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
 */
export function transferCanvasToWorker(
  canvas: Canvas,
  width: number,
  height: number,
): CanvasWorkerTransfer {
  return canvasModes(canvas).transferToWorker(width, height);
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
