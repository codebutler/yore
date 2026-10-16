/** Private field added to a worker boot message by the Canvas transfer bridge. */
export const WORKER_FRAME_PORTS = "__yoreCanvasFramePorts";

export interface WorkerBitmapFrameMessage {
  readonly type: "frame";
  readonly bitmap: unknown;
}

export interface WorkerPixelFrameMessage {
  readonly type: "frame";
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray;
}

export type WorkerFrameMessage = WorkerBitmapFrameMessage | WorkerPixelFrameMessage;

export interface WorkerFrameAck {
  readonly type: "ack" | "stop";
}
