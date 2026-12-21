// CanvasKit compiled once for the page, shared with every drawing thread (a
// Wren program's worker, a TypeScript app's painter worker). A compiled
// WebAssembly.Module crosses to a worker by postMessage, and the workers
// then share its code: each instantiates it (with its own small, growing
// memory) instead of fetching the 7 MB wasm and compiling its own copy.
//
// The first surface starts the compile; its worker does not wait for it and
// compiles for itself. Every surface attached after the compile settles
// carries the module (`kitModule()` answers synchronously: the attach message
// must go out in order with the requests that follow it).
//
// `localStorage["yore.canvas.kitShare"]="0"` turns sharing off (each worker
// compiles its own), for measuring one against the other.

import { readLocalStorage } from "../storage.ts";
import { flagLog } from "../perf-debug.ts";

/** `localStorage["yore.canvas.attachDebug"]="1"` traces every drawing-thread
 *  attach (its target and whether it carries the kit) as `[canvas-attach]`. */
export const ATTACH_DEBUG = "yore.canvas.attachDebug";

let compiled: WebAssembly.Module | null = null;
let compiling: Promise<void> | null = null;

/** The compiled CanvasKit, or null while it is still compiling (starting it
 *  on the first call). A failed compile is left to each worker to repeat. */
export function kitModule(root: string): WebAssembly.Module | null {
  if (readLocalStorage("yore.canvas.kitShare") === "0") return null;
  compiling ??= (() => {
    flagLog(ATTACH_DEBUG, "canvas-attach", "kit compile start", root);
    return WebAssembly.compileStreaming(fetch(new URL("vendor/canvaskit/canvaskit.wasm", root)))
      .then((module) => {
        flagLog(ATTACH_DEBUG, "canvas-attach", "kit compiled");
        compiled = module;
      })
      .catch((error: unknown) => {
        flagLog(ATTACH_DEBUG, "canvas-attach", "kit compile failed", String(error));
      });
  })();
  return compiled;
}
