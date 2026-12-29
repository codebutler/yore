// DOOM on a retained Canvas. In a browser its engine is WebAssembly in a worker
// (doom/internal/web-session.ts); on the Linux desktop it is a program in a
// process of its own (doom/internal/linux-session.ts). Either keeps its saves
// in its data folder and reaches the network only through the socket factory
// its caller supplies. The same session backs the DOOM app and
// EngineSurface("doom") on every renderer.
import type { Canvas } from "../gui/toolkit.ts";
import { doomEngine, type DoomLaunch, type DoomSession } from "./doom/internal/engine.ts";

export type { DoomLaunch, DoomSession } from "./doom/internal/engine.ts";
export type { WadFile } from "./doom/internal/wads.ts";

/** Starts DOOM in `canvas`; resolves once its first frame is drawn. */
export async function startDoom(canvas: Canvas, launch: DoomLaunch): Promise<DoomSession> {
  const { start } = await doomEngine.load();
  launch.signal.throwIfAborted();
  return start(canvas, launch);
}
