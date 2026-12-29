import type { CanvasPixels } from "../../platform/renderer/canvas-values-contract.ts";
import type { CanvasSurfaceAction } from "../../platform/renderer/types.ts";
import { registerSurface, unregisterSurface } from "../../platform/drawing/surfaces.ts";
import { RecordingSurface } from "../../platform/drawing/recording-surface.ts";
import { Bitmap, type Painter } from "../drawing.ts";
import { makePainter } from "./painters.ts";
import { canvasModes, type Canvas } from "./widgets/canvas.ts";

let nextSurface = -1;

/** Persistent artwork. Every operation resolves the canvas's current mounted
 * storage; no native object or generation can escape through this object. */
export class CanvasDrawing {
  constructor(private readonly canvas: Canvas) {}

  get width(): number {
    return canvasModes(this.canvas).size().width;
  }
  get height(): number {
    return canvasModes(this.canvas).size().height;
  }

  private action(action: CanvasSurfaceAction) {
    return canvasModes(this.canvas).drawingAction(action);
  }

  /** Paint over the current artwork. The Painter expires when this call ends.
   * Solid shapes, images, transforms and rectangular clips are supported;
   * unavailable commands/effects reject the batch before drawing. */
  paint(draw: (painter: Painter) => void): void {
    const id = nextSurface--;
    const recording = new RecordingSurface({ images: "bytes", metrics: "reject" });
    registerSurface(id, recording);
    try {
      draw(makePainter(id, 1, this.width, this.height, 1));
      this.action({ type: "draw", commands: recording.end(1) });
    } finally {
      unregisterSurface(id);
    }
  }

  /** Copy straight RGBA bytes, including RGB under transparent pixels. */
  readPixels(x = 0, y = 0, width = this.width, height = this.height): CanvasPixels {
    const result = this.action({ type: "read-pixels", x, y, width, height });
    if (result.type !== "canvas-pixels") throw new Error("Canvas returned no pixels");
    return result.pixels;
  }

  /** Replace pixels at the origin without blending; clips to the artwork. */
  writePixels(pixels: CanvasPixels): void {
    this.action({ type: "write-pixels", pixels });
  }

  /** Validate/decode an encoded image before changing any artwork. */
  decodeImage(bytes: Uint8Array): Bitmap {
    const result = this.action({ type: "decode-image", bytes });
    if (result.type !== "canvas-size") throw new Error("Canvas returned no decoded image");
    return new Bitmap(new Uint8Array(bytes));
  }

  /** Capture the current artwork, or its upper-left part of the size given,
   * as a copy-owned PNG. */
  encodePng(part?: { readonly width: number; readonly height: number }): Uint8Array {
    const result = this.action({
      type: "encode-png",
      ...(part ? { width: part.width, height: part.height } : {}),
    });
    if (result.type !== "canvas-bytes") throw new Error("Canvas returned no PNG");
    return result.bytes;
  }
}

export function canvasDrawing(canvas: Canvas): CanvasDrawing {
  canvasModes(canvas).claimDrawing();
  return new CanvasDrawing(canvas);
}
