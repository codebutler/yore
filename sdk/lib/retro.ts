// A game console on a Canvas: one libretro core and one game. In a browser the
// core is WebAssembly in a worker (retro/internal/web-session.ts); on the Linux
// desktop it is the system's own, in a process of its own
// (retro/internal/linux-session.ts). Battery saves are ordinary files in
// Retro's data folder. The Retro app is its user.
import type { Canvas } from "../gui/toolkit.ts";
import { wantPackages } from "../system/optional-packages.ts";
import { retroEngine, type RetroLaunch, type RetroSession } from "./retro/internal/engine.ts";

export type { RetroLaunch, RetroSession } from "./retro/internal/engine.ts";

/** Starts `launch.core` on `launch.rom` in `canvas`; resolves once the game
 *  runs. Null when it needs software that the user would rather not install. */
export async function startRetro(
  canvas: Canvas,
  launch: RetroLaunch,
): Promise<RetroSession | null> {
  const { start, packages } = await retroEngine.load();
  const needs = packages?.(launch.core) ?? [];
  if (
    needs.length &&
    !(await wantPackages(needs, {
      purpose: "Retro plays these games with it.",
      signal: launch.signal,
      ...(launch.parent ? { parent: launch.parent } : {}),
    }))
  )
    return null;
  launch.signal.throwIfAborted();
  return start(canvas, launch);
}
