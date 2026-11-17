// The worker's side of a TypeScript app's painter worker (the page's side is
// painter-worker-host.ts): holds the canvas's surface, runs the frames the
// page asks for through the app's handlers, commits what they drew, and
// carries the app's messages. The app reaches it through
// sdk/gui/drawing-worker.ts, which turns a frame into a Painter.
//
// Every frame the page asks for is answered with `idle`, drawn or not and
// whether or not a handler threw, so the canvas's pacing never waits on a
// frame that will not come.

import type { PainterWorkerResponse } from "./painter-worker-protocol.ts";
import type { PainterWorkerWireRequest } from "./painter-worker-wire.ts";
import { createSurfaceHost } from "./surface-host.ts";
import type { PainterWorkerHandlers, PainterWorkerPort } from "./painter-worker-service.ts";

export function servePainterWorker(handlers: PainterWorkerHandlers): PainterWorkerPort {
  const scope = self as unknown as {
    postMessage(message: PainterWorkerResponse): void;
    onmessage: ((event: MessageEvent<PainterWorkerWireRequest>) => void) | null;
  };
  const send = (message: PainterWorkerResponse) => {
    scope.postMessage(message);
  };
  const report = (error: unknown) => {
    send({
      type: "error",
      message: error instanceof Error ? (error.stack ?? error.message) : String(error),
    });
  };
  const surfaces = createSurfaceHost({
    picture: (surface, value) => {
      send({ type: "drawing-picture", surface, value });
    },
    trace: (text) => {
      send({ type: "trace", text });
    },
    pictureDrawn: (surface) => {
      send({ type: "committed", surface });
    },
    pixels: (surface, request, pixels) => {
      send({ type: "pixels", surface, request, pixels });
    },
    failed: (message) => {
      send({ type: "error", message });
    },
  });

  // Time spent on the program's messages since the last frame (reading the
  // message is where the browser deserializes it, so that is included).
  let messageMs = 0;
  scope.onmessage = (event) => {
    const started = performance.now();
    const data = event.data;
    if (data.type === "surface") {
      surfaces.handle(data);
      return;
    }
    if (data.type === "message") {
      try {
        handlers.message(data.data);
      } catch (error) {
        report(error);
      }
      messageMs += performance.now() - started;
      return;
    }
    const { surface, frame } = data;
    void surfaces.ready().then(async () => {
      const ran = performance.now();
      try {
        if (frame.kind === "update") handlers.update(surface, frame.elapsed, frame.now);
        else handlers.paint(surface, frame.frame, frame.size);
      } catch (error) {
        report(error);
      }
      const flushing = performance.now();
      for (const id of await surfaces.flush()) send({ type: "committed", surface: id });
      const timing = {
        messageMs,
        runMs: flushing - ran,
        flushMs: performance.now() - flushing,
      };
      messageMs = 0;
      send({ type: "idle", surface, timing });
    });
  };

  return {
    post: (data) => {
      send({ type: "message", data });
    },
  };
}
