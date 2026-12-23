// Remote canvas target tokens bridging RemoteRoot (in an app worker) to the
// worker's PainterWorkerHost and MeshHost proxies (#2703).
//
// Canvas.#beginDrawing and Canvas.#transferToWorker call invokeRenderer
// synchronously and pass the returned target straight to DrawingThread.attach
// or createMeshHost. In an app worker, RemoteRoot registers the widget's
// (window, id, width, height) metadata in these WeakMaps and returns a closed
// placeholder target; the worker-side proxy resolves the real main-thread
// target from the shadow Canvas node when it sends the attach/create RPC.

import type { DrawingTarget } from "../../platform/drawing/thread.ts";
import type { CanvasWorkerContext, WidgetId } from "../../platform/renderer/types.ts";
import type { CanvasWorkerTransfer } from "../../platform/renderer/canvas-values-contract.ts";
import type { WindowRef } from "./app-worker-protocol.ts";

export interface RemoteDrawingTargetInfo {
  readonly window: WindowRef;
  readonly id: WidgetId;
  readonly width: number;
  readonly height: number;
  /** What main's own target will say: false when its browser presents the
   *  worker's frames itself, so no frame callback ever comes. */
  readonly displayPaced: boolean;
}

export interface RemoteCanvasTransferInfo {
  readonly window: WindowRef;
  readonly id: WidgetId;
  readonly width: number;
  readonly height: number;
  readonly context: CanvasWorkerContext;
  /** As `RemoteDrawingTargetInfo.displayPaced`. */
  readonly displayPaced: boolean;
}

const drawingTargets = new WeakMap<object, RemoteDrawingTargetInfo>();
const canvasTransfers = new WeakMap<object, RemoteCanvasTransferInfo>();
const localDrawingCanvases = new Set<string>();

export type RemoteDrawingClaimer = (info: RemoteDrawingTargetInfo) => Promise<DrawingTarget>;
let drawingClaimer: RemoteDrawingClaimer | null = null;

function canvasKey(window: WindowRef, id: WidgetId): string {
  return `${String(window)}:${String(id)}`;
}

/** Bind main-thread canvas drawing-target claiming for nested worker threads
 *  (e.g. Wren VM workers running inside an app worker). */
export function bindRemoteDrawingClaimer(claimer: RemoteDrawingClaimer | null): () => void {
  drawingClaimer = claimer;
  return () => {
    if (drawingClaimer === claimer) drawingClaimer = null;
  };
}

/** Claim a real renderer-owned DrawingTarget from main for a worker-side
 *  RemoteDrawingTarget placeholder; returns null on the main thread. */
export function claimRemoteDrawingTarget(target: DrawingTarget): Promise<DrawingTarget> | null {
  const info = drawingTargets.get(target);
  if (!info || !drawingClaimer) return null;
  localDrawingCanvases.add(canvasKey(info.window, info.id));
  return drawingClaimer(info);
}

/** Whether `(window, id)` is drawn by a worker-side thread (rather than a
 *  main-hosted PainterWorkerHost), so RemoteRoot must forward its
 *  `drawing-picture` and `worker-frame-committed` commands to main. */
export function isLocalDrawingCanvas(window: WindowRef, id: WidgetId): boolean {
  return localDrawingCanvases.has(canvasKey(window, id));
}

export function clearLocalDrawingCanvas(window: WindowRef, id: WidgetId): void {
  localDrawingCanvases.delete(canvasKey(window, id));
}

export function registerRemoteDrawingTarget(info: RemoteDrawingTargetInfo): DrawingTarget {
  const token: DrawingTarget = info.displayPaced
    ? { type: "drawing-command-stream", displayPaced: true }
    : {
        type: "canvas-worker-transfer",
        width: info.width,
        height: info.height,
        displayPaced: false,
      };
  drawingTargets.set(token, info);
  return token;
}

export function remoteDrawingTargetOf(target: DrawingTarget): RemoteDrawingTargetInfo | null {
  return drawingTargets.get(target) ?? null;
}

export function registerRemoteCanvasTransfer(info: RemoteCanvasTransferInfo): CanvasWorkerTransfer {
  const token: CanvasWorkerTransfer = {
    type: "canvas-worker-transfer",
    width: info.width,
    height: info.height,
    displayPaced: info.displayPaced,
  };
  canvasTransfers.set(token, info);
  return token;
}

export function remoteCanvasTransferOf(
  transfer: CanvasWorkerTransfer,
): RemoteCanvasTransferInfo | null {
  return canvasTransfers.get(transfer) ?? null;
}
