// A MilkDrop visualizer on a retained Canvas: projectM with the Cream of the
// Crop presets. In a browser it is WebAssembly in a worker
// (milkdrop/internal/web-session.ts); on the Linux desktop it is a program in a
// process of its own (milkdrop/internal/linux-session.ts). The program owns the
// policy: which preset, when, and what audio.
import type { Canvas } from "../gui/toolkit.ts";
import {
  milkdropEngine,
  type MilkdropOptions,
  type MilkdropSession,
} from "./milkdrop/internal/engine.ts";

export {
  MilkdropUnavailableError,
  type MilkdropOptions,
  type MilkdropPreset,
  type MilkdropProgress,
  type MilkdropSession,
} from "./milkdrop/internal/engine.ts";

/** Starts MilkDrop in `canvas` (a Canvas never handed to anything else);
 *  resolves once the engine and its presets are loaded. Rejects with
 *  `MilkdropUnavailableError` when it cannot run here, and with an
 *  `AbortError` when `signal` ends it first. */
export async function startMilkdrop(
  canvas: Canvas,
  options: MilkdropOptions,
): Promise<MilkdropSession> {
  const { start } = await milkdropEngine.load();
  options.signal.throwIfAborted();
  return start(canvas, options);
}
