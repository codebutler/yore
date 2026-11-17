// Skia morph watch — what each frame of a maximize/restore/tile morph drew.
//
//   localStorage["yore.skia.morphDebug"] = "1"   // then reload
//
// One `[skia-morph]` line per window per frame: the frame's progress, the
// geometry the frame asked for, the size the window was laid out at, and
// the milliseconds that layout took. The two sizes
// must agree on every line; a window whose layout runs in a worker once drew
// its destination's layout inside the moving frame, so its content never
// followed the frame, and nothing but a line like this showed it.

import { storageHost } from "../storage-host.ts";
import type { SkiaTree } from "./skia-renderer.ts";

const FLAG = "yore.skia.morphDebug";

let on: boolean | undefined;

/** Whether the morph watch is on (read once). */
export function morphDebugging(): boolean {
  if (on !== undefined) return on;
  try {
    on = storageHost().local.get(FLAG) === "1";
  } catch {
    // No storage bound (a headless test): the watch stays off.
    on = false;
  }
  return on;
}

/** Logs one morph frame of one window under the `[skia-morph]` prefix. */
export function morphTrace(tree: SkiaTree, elapsed: number, layoutMs: number): void {
  const asked = tree.effectGeometry;
  const drawn = tree.layout.has(tree.scene.rootId) ? tree.layout.get(tree.scene.rootId).rect : null;
  console.log("[skia-morph]", {
    root: tree.scene.rootId,
    elapsed: Number(elapsed.toFixed(3)),
    asked: asked && `${String(Math.round(asked.width))}x${String(Math.round(asked.height))}`,
    drawn: drawn && `${String(Math.round(drawn.width))}x${String(Math.round(drawn.height))}`,
    layoutMs: Number(layoutMs.toFixed(2)),
  });
}
