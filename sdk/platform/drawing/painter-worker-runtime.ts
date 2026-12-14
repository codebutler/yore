// The worker's side of a TypeScript app's painter worker (the page's side is
// painter-worker-host.ts): holds the canvas's surface, runs the frames the
// page asks for through the app's handlers, commits what they drew, and
// carries the app's messages. The app reaches it through
// sdk/gui/drawing-worker.ts, which turns a frame into a Painter.
//
// The worker's entry chooses its transport (a web worker's, or Node's parent
// port) and its surfaces (CanvasKit in a browser, the native Skia library in
// a packaged app), and how the program module the page names is loaded:
// `startPainterWorker`.
//
// Every frame the page asks for is answered with `idle`, drawn or not and
// whether or not a handler threw, so the canvas's pacing never waits on a
// frame that will not come.

import type { PainterWorkerRequest, PainterWorkerResponse } from "./painter-worker-protocol.ts";
import {
  bindPainterWorkerRuntime,
  type PainterWorkerHandlers,
  type PainterWorkerPort,
} from "./painter-worker-service.ts";
import type { SurfaceHost, SurfaceHostEvents, SurfaceMessage } from "./surface-host-contract.ts";
import type { WorkerScope } from "../worker-scope.ts";

/** What a painter worker hears: the page's requests, its surfaces in the
 *  entry's own realization (`Surface`), and the first message, which names
 *  the program module. */
export type PainterWorkerIncoming<Surface extends SurfaceMessage> =
  | Exclude<PainterWorkerRequest, { readonly type: "surface" }>
  | Surface
  | { readonly type: "painter-worker-init"; readonly url: string };

function serve<Surface extends SurfaceMessage>(
  scope: WorkerScope<PainterWorkerIncoming<Surface>, PainterWorkerResponse>,
  createSurfaces: (events: SurfaceHostEvents) => SurfaceHost<Surface>,
  handlers: PainterWorkerHandlers,
): {
  readonly port: PainterWorkerPort;
  readonly handle: (data: PainterWorkerIncoming<Surface>) => void;
} {
  const send = (message: PainterWorkerResponse) => {
    scope.postMessage(message);
  };
  const report = (error: unknown) => {
    send({
      type: "error",
      message: error instanceof Error ? (error.stack ?? error.message) : String(error),
    });
  };
  const surfaces = createSurfaces({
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
  const handle = (data: PainterWorkerIncoming<Surface>) => {
    const started = performance.now();
    if (data.type === "painter-worker-init") return;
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
    port: {
      post: (data) => {
        send({ type: "message", data });
      },
    },
    handle,
  };
}

/** Starts a painter worker: binds the runtime the program module serves
 *  through (`servePainterWorker`), then loads the module the first message
 *  names with `load`. What arrives before the module has installed its
 *  handlers waits, then runs in order. A module that cannot load, or that
 *  installs no handler, fails the worker, as a module worker that cannot
 *  start does: its owner retires the thread, releases frame pacing and
 *  rejects pending reads. */
export function startPainterWorker<Surface extends SurfaceMessage>(
  scope: WorkerScope<PainterWorkerIncoming<Surface>, PainterWorkerResponse>,
  createSurfaces: (events: SurfaceHostEvents) => SurfaceHost<Surface>,
  load: (url: string) => Promise<unknown>,
): void {
  let handle: ((data: PainterWorkerIncoming<Surface>) => void) | null = null;
  bindPainterWorkerRuntime((handlers) => {
    if (handle) throw new Error("Painter worker is already served");
    const served = serve(scope, createSurfaces, handlers);
    handle = served.handle;
    return served.port;
  });
  const pending: PainterWorkerIncoming<Surface>[] = [];
  let loaded = false;
  let started = false;
  scope.onMessage((data) => {
    if (data.type === "painter-worker-init" && !started) {
      started = true;
      load(data.url)
        .then(() => {
          if (!handle) throw new Error("Painter worker installed no handler: " + data.url);
          loaded = true;
          for (const message of pending.splice(0)) handle(message);
        })
        .catch((error: unknown) => {
          queueMicrotask(() => {
            throw error;
          });
        });
      return;
    }
    if (loaded && handle) handle(data);
    else pending.push(data);
  });
}
