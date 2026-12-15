// The drawing thread for a canvas that shows a retained picture and has no
// thread of its own (canvas-painting.ts): the desktop's one picture worker
// (sdk/platform/drawing/picture-worker.ts), started the first time a canvas
// needs it and ended a while after the last one lets go, so a page that
// stops designing gives its CanvasKit back. A window whose program has a
// thread (setWindowDrawing) still draws in that thread.
//
// This is shared by design — one worker for every such canvas on the page —
// which is why the page-wide state below is allowed: it is a service, not a
// program's.

import type { DrawingThread, PainterWorkerHost } from "../../platform/drawing/thread.ts";
import {
  canSpawnPainterWorkers,
  onPainterWorkersWithdrawn,
  spawnPainterWorker,
} from "./painter-workers.ts";

/** How long the worker outlives its last canvas (a designer re-renders, an
 *  example re-runs: neither should pay to start CanvasKit again). */
const LINGER_MS = 30_000;

let host: PainterWorkerHost | null = null;
let users = 0;
let lingering: ReturnType<typeof setTimeout> | null = null;

function acquire(): PainterWorkerHost {
  if (lingering !== null) clearTimeout(lingering);
  lingering = null;
  users++;
  host ??= spawnPainterWorker(new URL("../../platform/drawing/picture-worker.ts", import.meta.url));
  return host;
}

function release(): void {
  users = Math.max(0, users - 1);
  // No worker (the desktop withdrew it): nothing to linger for, and a timer
  // armed now would hold a native session open.
  if (users > 0 || lingering !== null || host === null) return;
  lingering = setTimeout(() => {
    lingering = null;
    if (users > 0) return;
    host?.terminate();
    host = null;
  }, LINGER_MS);
}

// The desktop is going: end the worker now rather than after its linger. Its
// timer (and the worker) would otherwise keep a native session's process
// alive for LINGER_MS after the last window closed.
onPainterWorkersWithdrawn(() => {
  if (lingering !== null) clearTimeout(lingering);
  lingering = null;
  users = 0;
  host?.terminate();
  host = null;
});

const shared: DrawingThread = {
  attach(transfer, size, appearance, events, options) {
    return acquire().thread.attach(transfer, size, appearance, events, options);
  },
  resize: (surface, size) => host?.thread.resize(surface, size),
  picture: (surface, frame, picture) => host?.thread.picture(surface, frame, picture),
  appearance: (surface, appearance) => host?.thread.appearance(surface, appearance),
  read: (surface) =>
    host?.thread.read?.(surface) ??
    Promise.reject(new Error("Canvas: the picture thread has stopped")),
  detach(surface) {
    host?.thread.detach(surface);
    release();
  },
};

/** A host's own thread for retained pictures, in place of the worker: the
 *  macOS app's (sdk/platform/drawing/picture-replay.ts), whose renderer
 *  replays whole pictures and starts no painter workers. */
let provided: DrawingThread | null = null;

/** Install the host's picture thread (the platform root does, once); the
 *  returned function takes it out again. */
export function providePictureThread(thread: DrawingThread): () => void {
  if (provided) throw new Error("Canvas: a picture thread is already provided");
  provided = thread;
  return () => {
    if (provided === thread) provided = null;
  };
}

/** The host's picture thread, else the shared picture worker, or null with
 *  neither (a headless test). */
export function pictureThread(): DrawingThread | null {
  return provided ?? (canSpawnPainterWorkers() ? shared : null);
}
