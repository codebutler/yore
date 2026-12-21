// Worker composition root: rendering dependencies belong here, outside the
// program's semantic GUI graph. A browser (and the Bun desktop) draws with
// CanvasKit and loads the program module from its URL.
import { webWorkerScope } from "../web-worker.ts";
import type { PainterWorkerResponse } from "./painter-worker-protocol.ts";
import { startPainterWorker, type PainterWorkerIncoming } from "./painter-worker-runtime.ts";
import { createSurfaceHost } from "./surface-host.ts";
import type { SurfaceWireRequest } from "./surface-wire.ts";

startPainterWorker(
  webWorkerScope<PainterWorkerIncoming<SurfaceWireRequest>, PainterWorkerResponse>(),
  createSurfaceHost,
  (url) => import(/* @vite-ignore */ url),
);
