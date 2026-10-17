/**
 * Closed canvas values shared by the retained widget and its renderer.
 *
 * These values describe pixels and transferable capabilities only.  A caller
 * never receives a native canvas, a rendering context, or an object whose
 * methods mirror the browser drawing API.
 */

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
