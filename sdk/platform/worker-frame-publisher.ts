// Worker-side frame export. A browser worker snapshots its OffscreenCanvas;
// native software workers copy their RGBA buffer. Both paths use one in-flight
// frame and coalesce dirty commits while waiting for the renderer's ack.
import { WORKER_FRAME_PORTS, type WorkerFrameAck } from "../std/worker-frame-protocol.ts";

/** The consumer's reply on a frame port, or null for any other message. */
function ackType(data: unknown): WorkerFrameAck["type"] | null {
  if (typeof data !== "object" || data === null || !("type" in data)) return null;
  return data.type === "ack" || data.type === "stop" ? data.type : null;
}

interface PixelCanvas {
  readonly width: number;
  readonly height: number;
  pixels(): Uint8ClampedArray;
}

/** Null when the worker's canvas is drawn directly or through native WebGL. */
export function workerFramePublisher(
  boot: object,
  binding: string,
  canvas: unknown,
): (() => void) | null {
  const ports = (boot as Record<string, unknown>)[WORKER_FRAME_PORTS] as
    | Record<string, MessagePort>
    | undefined;
  const port = ports?.[binding];
  if (!port) return null;
  const pixelCanvas =
    canvas !== null &&
    typeof canvas === "object" &&
    typeof (canvas as PixelCanvas).pixels === "function"
      ? (canvas as PixelCanvas)
      : null;
  const browserCanvas =
    !pixelCanvas && typeof OffscreenCanvas !== "undefined" && canvas instanceof OffscreenCanvas
      ? canvas
      : null;
  if (!browserCanvas && !pixelCanvas)
    throw new Error("Worker frame port requires a readable canvas");
  let closed = false;
  let awaitingAck = false;
  let dirty = false;

  const isClosed = () => closed;
  const needsSend = () => !awaitingAck && dirty;
  const send = async () => {
    if (closed || awaitingAck || !dirty) return;
    dirty = false;
    awaitingAck = true;
    let bitmap: ImageBitmap | null = null;
    try {
      if (browserCanvas) {
        bitmap = await createImageBitmap(browserCanvas);
        if (isClosed()) return;
        port.postMessage({ type: "frame", bitmap }, [bitmap]);
        bitmap = null;
      } else if (pixelCanvas) {
        const { width, height } = pixelCanvas;
        const pixels = pixelCanvas.pixels().slice();
        if (isClosed()) return;
        port.postMessage({ type: "frame", width, height, pixels }, [pixels.buffer]);
      }
    } catch (error) {
      awaitingAck = false;
      console.error("[worker-frame] snapshot failed", error);
    } finally {
      bitmap?.close();
    }
    if (needsSend()) void send();
  };
  port.onmessage = (event: MessageEvent<unknown>) => {
    const reply = ackType(event.data);
    if (reply === "stop") {
      closed = true;
      port.close();
      return;
    }
    if (reply !== "ack") return;
    awaitingAck = false;
    if (dirty) void send();
  };
  port.start();
  return () => {
    if (closed) return;
    dirty = true;
    void send();
  };
}

/** Frames another thread already snapshotted (an engine's render thread),
 *  forwarded to the renderer's frame port: one in flight, the latest waiting,
 *  older ones closed. Returns null when the binding has no port (the renderer
 *  shows the canvas itself). */
export function workerBitmapForwarder(
  boot: object,
  binding: string,
  includeSize = false,
): (((bitmap: ImageBitmap) => void) & { stop: () => void }) | null {
  const ports = (boot as Record<string, unknown>)[WORKER_FRAME_PORTS] as
    | Record<string, MessagePort>
    | undefined;
  const port = ports?.[binding];
  if (!port) return null;
  let closed = false;
  let awaitingAck = false;
  let waiting: ImageBitmap | null = null;
  const send = () => {
    if (closed || awaitingAck || !waiting) return;
    const bitmap = waiting;
    waiting = null;
    awaitingAck = true;
    try {
      port.postMessage(
        includeSize
          ? { type: "frame", width: bitmap.width, height: bitmap.height, bitmap }
          : { type: "frame", bitmap },
        [bitmap],
      );
    } catch (error) {
      bitmap.close();
      throw error;
    }
  };
  const stop = () => {
    closed = true;
    waiting?.close();
    waiting = null;
    port.close();
  };
  port.onmessage = (event: MessageEvent<unknown>) => {
    const reply = ackType(event.data);
    if (reply === "stop") {
      stop();
      return;
    }
    if (reply !== "ack") return;
    awaitingAck = false;
    send();
  };
  port.start();
  return Object.assign(
    (bitmap: ImageBitmap) => {
      if (closed) {
        bitmap.close();
        return;
      }
      waiting?.close();
      waiting = bitmap;
      send();
    },
    { stop },
  );
}
