// The page's side of a TypeScript app's painter worker: the module worker the
// app names with `Canvas.painterWorker(url)`, where its Update and Paint run
// and its Painter either draws on the transferred surface or streams a
// complete picture back to its renderer. This spawns the worker, is the canvas's DrawingThread — surfaces as
// for a Wren program's worker, plus `frame`, since the handlers live over
// there — and carries the app's own messages both ways.
//
// The worker's side is painter-worker-runtime.ts; the app reaches it through
// sdk/gui/drawing-worker.ts. The shell installs this as the toolkit's
// painter-worker spawner (sdk/gui/internal/painter-workers.ts): sdk/gui
// cannot start a worker itself.

import type { JsonValue } from "../../std/json-value.ts";
import { postDrawingTarget } from "./drawing-target.ts";
import { painterWorkers } from "./painter-worker-factory.ts";
import { readLocalStorage } from "../storage.ts";
import type { PainterWorkerRequest } from "./painter-worker-protocol.ts";
import type { DrawingSurfaceEvents, DrawingThread, PainterWorkerHost } from "./thread.ts";
import type { PixelsSpec } from "./surfaces.ts";
import { ATTACH_DEBUG } from "./kit-module.ts";
import { flagLog } from "../perf-debug.ts";

/** The site's root URL: CanvasKit and the fonts load from under it. */
const SITE_ROOT = new URL("../../../", import.meta.url).href;
const FRAME_DEBUG = "yore.wrench.frameDebug";

export function spawnPainterWorker(url: URL | string): PainterWorkerHost {
  const owned = painterWorkers.create();
  const worker = owned.worker;
  worker.postMessage({ type: "painter-worker-init", url: new URL(String(url), SITE_ROOT).href });
  const surfaces = new Map<number, DrawingSurfaceEvents>();
  const messages = new Set<(data: JsonValue) => void>();
  const errors = new Set<(message: string) => void>();
  const reads = new Map<number, { resolve(p: PixelsSpec): void; reject(e: Error): void }>();
  let nextSurface = 0;
  let nextRead = 0;
  let dead = false;

  const fail = (message: string) => {
    for (const fn of errors) fn(message);
    if (!errors.size) console.warn("[painter-worker]", message);
  };
  const post = (message: PainterWorkerRequest) => {
    if (!dead) worker.postMessage(message);
  };

  worker.onMessage((data) => {
    switch (data.type) {
      case "drawing-picture":
        surfaces.get(data.surface)?.picture(data.value);
        break;
      case "committed":
        surfaces.get(data.surface)?.committed();
        break;
      case "idle":
        surfaces.get(data.surface)?.idle(data.timing);
        break;
      case "message":
        for (const fn of messages) fn(data.data);
        break;
      case "pixels": {
        const read = reads.get(data.request);
        reads.delete(data.request);
        if (data.pixels) read?.resolve(data.pixels);
        else read?.reject(new Error("Canvas: the drawing thread does not hold this surface"));
        break;
      }
      case "error":
        fail(data.message);
        break;
      case "trace":
        console.log("[wrench-frame] painter worker", data.text);
        break;
    }
  });
  const stopped = (message: string) => {
    if (dead) return;
    dead = true;
    fail(message);
    // Nothing more will be drawn; let every canvas stop waiting on it.
    for (const events of surfaces.values()) events.idle();
    for (const read of reads.values()) read.reject(new Error("Canvas: the drawing thread stopped"));
    reads.clear();
    owned.dispose().catch((error: unknown) => {
      console.error("[painter-worker] termination failed", error);
    });
  };
  worker.onError((error) => {
    stopped(error instanceof Error ? error.message : String(error));
  });
  owned.signal.addEventListener(
    "abort",
    () => {
      stopped("the painter worker stopped");
    },
    {
      once: true,
    },
  );

  const thread: DrawingThread = {
    attach(transfer, size, appearance, events, options) {
      const surface = ++nextSurface;
      surfaces.set(surface, events);
      flagLog(ATTACH_DEBUG, "canvas-attach", "painter attach", {
        surface,
        dead,
        target: transfer.type,
      });
      if (!dead) {
        try {
          postDrawingTarget(worker, transfer, {
            type: "surface",
            op: "attach",
            surface,
            size,
            appearance,
            root: SITE_ROOT,
            trace: readLocalStorage(FRAME_DEBUG) === "1",
            ...(options?.software ? { software: true } : {}),
          });
        } catch (error) {
          // A host that refuses the surface ends the worker like a crash:
          // every canvas stops waiting, and the app hears why (onError).
          // Thrown from here it once took down the whole iOS desktop (#2894).
          stopped(error instanceof Error ? error.message : String(error));
        }
      }
      return surface;
    },
    resize: (surface, size) => {
      post({ type: "surface", op: "resize", surface, size });
    },
    picture: (surface, frame, picture) => {
      post({ type: "surface", op: "picture", surface, frame, picture });
    },
    appearance: (surface, appearance) => {
      post({ type: "surface", op: "appearance", surface, appearance });
    },
    read(surface) {
      if (dead) return Promise.reject(new Error("Canvas: the drawing thread stopped"));
      const request = ++nextRead;
      return new Promise((resolve, reject) => {
        reads.set(request, { resolve, reject });
        post({ type: "surface", op: "read", surface, request });
      });
    },
    detach(surface) {
      surfaces.delete(surface);
      post({ type: "surface", op: "detach", surface });
    },
    frame(surface, frame) {
      if (dead) surfaces.get(surface)?.idle();
      else post({ type: "frame", surface, frame });
    },
  };

  return {
    thread,
    post: (data) => {
      post({ type: "message", data });
    },
    onMessage(fn) {
      messages.add(fn);
      return () => messages.delete(fn);
    },
    onError(fn) {
      errors.add(fn);
      return () => errors.delete(fn);
    },
    terminate() {
      dead = true;
      surfaces.clear();
      for (const read of reads.values())
        read.reject(new Error("Canvas: the drawing thread stopped"));
      reads.clear();
      owned.dispose().catch((error: unknown) => {
        console.error("[painter-worker] termination failed", error);
      });
    },
  };
}
