// Renderer-injected native surface for the vendored DOOM engine. The app owns
// mode/network policy; this adapter owns the SDL canvas and EngineHost.

import { createEngineHostOnCanvas } from "../engine-host.ts";
import type { EngineSurfaceEngine, EngineSurfaceHandlers } from "../engine-surface.ts";
import { bootEngine, shutdownEngine } from "./doom-engine.ts";
import type { EngineSurfaceLoad } from "../renderer/engine-surface-contract.ts";

function checkMode(url: string): void {
  const mode = url.replace(/^doom:\/\//, "");
  if (mode === "sp" || mode === "host" || mode === "join") return;
  throw new Error(`unsupported DOOM mode: ${mode}`);
}

export function createDoomEngine(
  canvas: HTMLCanvasElement,
  handlers: EngineSurfaceHandlers,
): EngineSurfaceEngine {
  canvas.style.display = "block";
  canvas.style.width = "640px";
  canvas.style.height = "480px";
  canvas.style.imageRendering = "pixelated";
  canvas.style.background = "#000";
  canvas.style.outline = "0";

  const host = createEngineHostOnCanvas(canvas, {
    canvasId: "canvas",
    sizing: "attr-driven",
    size: { width: 640, height: 480 },
    tabIndex: -1,
    contextMenu: "suppress",
  });
  let last: EngineSurfaceLoad | null = null;
  let booting: Promise<boolean> | null = null;
  let running = false;
  let disposed = false;

  // The engine runs once per surface: a load while it boots or runs is
  // refused (the emscripten globals cannot hold a second game).
  async function load(options: EngineSurfaceLoad): Promise<void> {
    if (disposed) return;
    if (booting) {
      await booting;
      return;
    }
    if (running) return;
    checkMode(options.url);
    last = options;
    const policy = options.doom ?? {};
    handlers.onOverlay("Starting DOOM…");
    booting = bootEngine({
      host,
      extraArgs: [...(policy.extraArgs ?? [])],
      useUserWads: policy.useUserWads,
      userWads: policy.userWads,
    }).then(() => true);
    try {
      running = await booting;
    } finally {
      booting = null;
    }
    if (disposed) return;
    if (!running) {
      handlers.onStatus("Idle");
      return;
    }
    handlers.onOverlay(null);
    handlers.onStatus("Ready");
    host.focus();
  }

  return {
    load,
    reload: () => (last ? load(last) : Promise.resolve()),
    resize: async () => {},
    dispose() {
      if (disposed) return;
      disposed = true;
      const settled = booting?.then(
        () => undefined,
        () => undefined,
      );
      void (settled ?? Promise.resolve()).then(async () => {
        await shutdownEngine();
      });
    },
  };
}
