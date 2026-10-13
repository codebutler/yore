/**
 * Closed canvas values shared by the retained widget and its renderer.
 *
 * These values describe pixels and transferable capabilities only.  A caller
 * never receives a native canvas, a rendering context, or an object whose
 * methods mirror the browser drawing API.
 */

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

/** Renderer-owned camera target. It exposes frame sampling and semantic scene
 * submission, never a native drawing context. */
export interface CanvasCameraSurface {
  readonly width: number;
  readonly height: number;
  resize(width: number, height: number): void;
  sample(frame: DrawableFrame, width: number, height: number, mirror: boolean): CanvasPixels;
  show(frame: DrawableFrame, width: number, height: number, mirror: boolean): void;
  overlay(
    color: ThemeColor,
    composite?: "source-over" | "screen",
    scanlines?: { readonly step: number; readonly height: number },
  ): void;
  writePixels(pixels: CanvasPixels): void;
  readPixels(): CanvasPixels;
  applyMask(mask: DrawableFrame, mirror: boolean, background: ThemeColor): void;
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
