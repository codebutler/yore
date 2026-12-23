import { expect, test } from "bun:test";
import type { PainterWorkerResponse } from "./painter-worker-protocol.ts";
import { startPainterWorker, type PainterWorkerIncoming } from "./painter-worker-runtime.ts";
import { servePainterWorker } from "./painter-worker-service.ts";
import {
  createQueuedSurfaceHost,
  type QueuedSurfaceRequest,
  type SurfaceAttachMessage,
} from "./queued-surface-host.ts";
import { RecordingSurface } from "./recording-surface.ts";
import { drawingBackend, registerSurface, unregisterSurface } from "./surfaces.ts";

// A canvas taken out of its window lets its surface go at once, with a frame
// already asked for: the frame is drawn first, on the surface it was for.
test("a frame asked for before its surface was let go is drawn before it goes", async () => {
  type Incoming = PainterWorkerIncoming<QueuedSurfaceRequest<SurfaceAttachMessage>>;
  const sent: PainterWorkerResponse[] = [];
  let hear: (data: Incoming) => void = () => {};
  const calls: string[] = [];
  startPainterWorker<QueuedSurfaceRequest<SurfaceAttachMessage>>(
    {
      postMessage: (message) => void sent.push(message),
      onMessage: (handler) => {
        hear = handler;
        return () => {};
      },
    },
    (events) =>
      createQueuedSurfaceHost(events, async () => {
        await Promise.resolve();
        return {
          async attachSurface(data: SurfaceAttachMessage) {
            await Promise.resolve();
            registerSurface(data.surface, new RecordingSurface());
          },
          resizeSurface() {},
          setSurfaceAppearance() {},
          drawPicture: () => false,
          readSurface: () => null,
          detachSurface(id: number) {
            calls.push(`detach ${String(id)}`);
            unregisterSurface(id);
          },
          flushSurfaces: () => [],
        };
      }),
    async () => {
      await Promise.resolve();
      servePainterWorker({
        update: (surface) => void calls.push(`update ${String(surface)}`),
        paint(surface, frame) {
          drawingBackend(surface, frame).clear(null);
          calls.push(`paint ${String(surface)}`);
        },
        message() {},
      });
    },
  );
  const size = { width: 4, height: 3, density: 1 };
  const frames = (surface: number) => {
    hear({ type: "surface", op: "attach", surface });
    hear({ type: "frame", surface, frame: { kind: "update", elapsed: 0, now: 0 } });
    hear({ type: "frame", surface, frame: { kind: "paint", frame: 1, size } });
    hear({ type: "surface", op: "detach", surface });
  };
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

  hear({ type: "painter-worker-init", url: "program" });
  frames(9101); // While the program loads.
  await settled();
  frames(9102); // While it runs.
  await settled();
  expect(sent.filter((message) => message.type === "error")).toEqual([]);
  expect(calls).toEqual(
    [9101, 9102].flatMap((id) => [
      `update ${String(id)}`,
      `paint ${String(id)}`,
      `detach ${String(id)}`,
    ]),
  );
});
