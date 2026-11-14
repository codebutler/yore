// The worker's side of a TypeScript app's painter worker (the page's side is
// painter-worker-host.ts): holds the canvas's surface, runs the frames the
// page asks for through the app's handlers, commits what they drew, and
// carries the app's messages. The app reaches it through
// sdk/gui/drawing-worker.ts, which turns a frame into a Painter.
//
// Every frame the page asks for is answered with `idle`, drawn or not and
// whether or not a handler threw, so the canvas's pacing never waits on a
// frame that will not come.

import type { JsonValue } from "../../std/json-value.ts";
import type { PainterWorkerRequest, PainterWorkerResponse } from "./painter-worker-protocol.ts";
import { createSurfaceHost } from "./surface-host.ts";
import type { DrawingSurfaceSize } from "./thread.ts";

export interface PainterWorkerHandlers {
  update(surface: number, elapsed: number, now: number): void;
  paint(surface: number, frame: number, size: DrawingSurfaceSize): void;
  message(data: JsonValue): void;
}

export interface PainterWorkerPort {
  /** Send the page a message. */
  post(data: JsonValue): void;
}

export function servePainterWorker(handlers: PainterWorkerHandlers): PainterWorkerPort {
  const scope = self as unknown as {
    postMessage(message: PainterWorkerResponse): void;
    onmessage: ((event: MessageEvent<PainterWorkerRequest>) => void) | null;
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

  scope.onmessage = ({ data }) => {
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
      return;
    }
    const { surface, frame } = data;
    void surfaces.ready().then(async () => {
      try {
        if (frame.kind === "update") handlers.update(surface, frame.elapsed, frame.now);
        else handlers.paint(surface, frame.frame, frame.size);
      } catch (error) {
        report(error);
      }
      for (const id of await surfaces.flush()) send({ type: "committed", surface: id });
      send({ type: "idle", surface });
    });
  };

  return {
    post: (data) => {
      send({ type: "message", data });
    },
  };
}
