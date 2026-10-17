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
import { canSpawnPainterWorkers, spawnPainterWorker } from "./painter-workers.ts";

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
  if (users > 0 || lingering !== null) return;
  lingering = setTimeout(() => {
    lingering = null;
    if (users > 0) return;
    host?.terminate();
    host = null;
  }, LINGER_MS);
}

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

/** The shared picture thread, or null with no desktop to start one (a
 *  headless test). */
export function pictureThread(): DrawingThread | null {
  return canSpawnPainterWorkers() ? shared : null;
}
