// Who starts a painter worker (`Canvas.painterWorker(url)`). sdk/gui cannot
// start a worker itself, so the shell installs the spawner at boot
// (sdk/platform/drawing/painter-worker-host.ts).

import type { PainterWorkerHost } from "../../platform/drawing/thread.ts";

let spawner: ((url: URL | string) => PainterWorkerHost) | null = null;
const withdrawals = new Set<() => void>();

/** Install the desktop's painter-worker spawner (the shell does, once; a
 *  test that installed a fake passes null to take it out again). Taking it
 *  out tells everyone `onPainterWorkersWithdrawn` registered: the desktop is
 *  going, and a worker it started must not outlive it. */
export function providePainterWorkers(
  spawn: ((url: URL | string) => PainterWorkerHost) | null,
): void {
  const withdrawn = spawner !== null && spawn === null;
  spawner = spawn;
  if (withdrawn) for (const withdraw of withdrawals) withdraw();
}

/** Calls `fn` when the spawner is taken out; the returned function stops it. */
export function onPainterWorkersWithdrawn(fn: () => void): () => void {
  withdrawals.add(fn);
  return () => {
    withdrawals.delete(fn);
  };
}

/** Whether the desktop has installed a spawner (a headless test has none). */
export function canSpawnPainterWorkers(): boolean {
  return spawner !== null;
}

/** Start the painter worker `url` names. */
export function spawnPainterWorker(url: URL | string): PainterWorkerHost {
  if (!spawner) throw new Error("Canvas: painter workers need the desktop (none is installed).");
  return spawner(url);
}
