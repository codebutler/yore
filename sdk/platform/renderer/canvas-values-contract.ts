/**
 * Closed canvas values shared by the retained widget and its renderer.
 *
 * These values describe pixels and transferable capabilities only.  A caller
 * never receives a native canvas, a rendering context, or an object whose
 * methods mirror the browser drawing API.
 */

import type { SkiaApi as CanvasKit, SkiaSurface as Surface } from "./skia-api.ts";
import type { DrawableFrame } from "./camera-source-contract.ts";
import type { ThemeColor } from "./types.ts";

export interface CanvasPixels {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

/** Opaque capability used by the platform worker bridge. */
export interface CanvasWorkerTransfer {
  readonly type: "canvas-worker-transfer";
  readonly width: number;
  readonly height: number;
  /** Who paces the worker. `true`: a compositing renderer shows this surface,
   *  so the worker commits each frame (`Canvas.workerFrameCommitted`) and draws
   *  only on the frame callback (`Canvas.onWorkerFrameDue`). `false`: the
   *  platform presents the worker's frames itself, so the worker keeps its own
   *  animation clock and stays independent of a stalled main thread. */
  readonly displayPaced: boolean;
}

/** A decoded source image represented without exposing its native handle. */
export interface CanvasImage {
  readonly type: "image";
  readonly src: string;
  readonly width: number;
  readonly height: number;
  /** Copy-owned encoded payload when the producer can provide one. Renderers
   * must not retain or mutate a caller-owned view without copying it. */
  readonly encoded?: Uint8Array;
  readonly mime?: "image/png" | "image/jpeg" | "image/webp";
}

/** Renderer-owned Paint capability. Operations are editor-domain values,
 * rather than a method-for-method drawing context. The native bitmap remains
 * private to the renderer. */
export interface CanvasPixelEditor {
  readonly width: number;
  readonly height: number;
  resize(width: number, height: number): void;
  clear(): void;
  fill(color: string): void;
  stampLine(x0: number, y0: number, x1: number, y1: number, color: string, size: number): void;
  strokeRect(x0: number, y0: number, x1: number, y1: number, color: string, size: number): void;
  strokeEllipse(x0: number, y0: number, x1: number, y1: number, color: string, size: number): void;
  floodFill(x: number, y: number, color: string): void;
  pickColor(x: number, y: number): string;
  readPixels(): CanvasPixels;
  writePixels(pixels: CanvasPixels): void;
  overlayPixels(pixels: CanvasPixels): void;
  blitImage(image: CanvasImage, x: number, y: number): void;
  snapshot(): CanvasImage;
}

/**
 * A generation-scoped loan of the host's real CanvasKit surface.
 *
 * The host owns and disposes `surface`; callers own every Paint, Path, and
 * Image they create. `current()` is a cooperative stale-generation check: it
 * cannot prevent a caller from invoking methods on a raw stale Surface.
 * `present()` is enforced and rejects after resize, detach, or disposal.
 */
export interface CanvasKitSurfaceReceipt {
  readonly type: "canvaskit-surface";
  readonly kit: CanvasKit;
  readonly surface: Surface;
  current(): boolean;
  present(): void;
}

/** Renderer-owned camera target. It exposes frame sampling and semantic scene
 * submission, never a native drawing context. */
export interface CanvasCameraSurface {
  readonly width: number;
  readonly height: number;
  resize(width: number, height: number): void;
  sample(frame: DrawableFrame, width: number, height: number): CanvasPixels;
  show(frame: DrawableFrame, width: number, height: number, mirror?: boolean): void;
  overlay(
    color: ThemeColor,
    composite?: "source-over" | "screen",
    scanlines?: { readonly step: number; readonly height: number },
  ): void;
  writePixels(pixels: CanvasPixels): void;
  snapshot(): CanvasImage;
  applyMask(mask: DrawableFrame): void;
  /** Shows lines of monospace text over a solid background, one
   *  `cellWidth`×`cellHeight` cell per character (Cam's ASCII filter); the
   *  surface takes the grid's size. */
  textGrid(grid: CanvasTextGrid): void;
}

/** Lines of monospace text, a cell per character, for `textGrid`. */
export interface CanvasTextGrid {
  readonly lines: readonly string[];
  readonly cellWidth: number;
  readonly cellHeight: number;
  /** The text's size, in pixels. */
  readonly size: number;
  readonly color: ThemeColor;
  readonly background: ThemeColor;
}

/** Closed ordered-dither value used by pixel-oriented scene producers. */
export interface CanvasDither {
  readonly type: "dither";
  readonly color: string;
  readonly density: number;
  readonly surface: string;
}
