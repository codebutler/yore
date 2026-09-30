// Who starts a painter worker (`Canvas.painterWorker(url)`). sdk/gui cannot
// start a worker itself, so the shell installs the spawner at boot
// (sdk/platform/drawing/painter-worker-host.ts), the way the window system
// installs the window presenter.

import type { PainterWorkerHost } from "../../platform/drawing/thread.ts";

let spawner: ((url: URL | string) => PainterWorkerHost) | null = null;

/** Install the desktop's painter-worker spawner (the shell does, once). */
export function providePainterWorkers(spawn: (url: URL | string) => PainterWorkerHost): void {
  spawner = spawn;
}

/** Start the painter worker `url` names. */
export function spawnPainterWorker(url: URL | string): PainterWorkerHost {
  if (!spawner) throw new Error("Canvas: painter workers need the desktop (none is installed).");
  return spawner(url);
}
