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
}

export interface RemoteCanvasTransferInfo {
  readonly window: WindowRef;
  readonly id: WidgetId;
  readonly width: number;
  readonly height: number;
  readonly context: CanvasWorkerContext;
}

const drawingTargets = new WeakMap<object, RemoteDrawingTargetInfo>();
const canvasTransfers = new WeakMap<object, RemoteCanvasTransferInfo>();

export function registerRemoteDrawingTarget(info: RemoteDrawingTargetInfo): DrawingTarget {
  const token: DrawingTarget = { type: "drawing-command-stream", displayPaced: true };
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
    displayPaced: true,
  };
  canvasTransfers.set(token, info);
  return token;
}

export function remoteCanvasTransferOf(
  transfer: CanvasWorkerTransfer,
): RemoteCanvasTransferInfo | null {
  return canvasTransfers.get(transfer) ?? null;
}
