// A Flash movie on a retained Canvas, played by Ruffle. In a browser Ruffle is
// WebAssembly in a worker (flash/internal/web-session.ts); on the Linux desktop
// it is a program in a process of its own (flash/internal/linux-session.ts).
// What movies keep (SharedObjects) is in shared-objects.json in Flash's data
// folder. The Flash app's player is its user.
import type { Canvas } from "../gui/toolkit.ts";
import { flashEngine, type FlashLaunch, type FlashSession } from "./flash/internal/engine.ts";

export type { FlashLaunch, FlashSession } from "./flash/internal/engine.ts";

/** Starts the movie in `canvas`; resolves once it is playing. */
export async function startFlash(canvas: Canvas, launch: FlashLaunch): Promise<FlashSession> {
  const { start } = await flashEngine.load();
  launch.signal.throwIfAborted();
  return start(canvas, launch);
}
