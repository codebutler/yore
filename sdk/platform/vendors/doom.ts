// Renderer-injected native surface for the vendored DOOM engine. The app owns
// mode/network policy; this adapter owns the SDL canvas and EngineHost.

import { createEngineHostOnCanvas } from "../renderer/dom/engine-host.ts";
import type { EngineSurfaceEngine, EngineSurfaceHandlers } from "../renderer/dom/engine-surface.ts";
import { bootEngine, shutdownEngine } from "./doom-engine.ts";
import type { DoomBootPolicy, DoomMode } from "../renderer/engine-surface-contract.ts";

export interface DoomEngineController {
  prepare(mode: DoomMode): Promise<DoomBootPolicy | null>;
  shutdown(): Promise<void>;
}

function controllerFrom(handlers: EngineSurfaceHandlers): DoomEngineController {
  const controller = handlers.controller?.doom;
  if (!controller?.prepare || !controller.shutdown) {
    throw new Error("DOOM engine surface requires an injected controller");
  }
  return controller;
}

function modeFromUrl(url: string): DoomMode {
  const mode = url.replace(/^doom:\/\//, "");
  if (mode === "sp" || mode === "host" || mode === "join") return mode;
  throw new Error(`unsupported DOOM mode: ${mode}`);
}

export function createDoomEngine(
  canvas: HTMLCanvasElement,
  handlers: EngineSurfaceHandlers,
): EngineSurfaceEngine {
  const controller = controllerFrom(handlers);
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
  let lastMode: DoomMode = "sp";
  let booting: Promise<boolean> | null = null;
  let disposed = false;

  async function load(url: string): Promise<void> {
    if (disposed) return;
    if (booting) {
      await booting;
      return;
    }
    lastMode = modeFromUrl(url);
    handlers.onOverlay("Starting DOOM…");
    const policy = await controller.prepare(lastMode);
    if (!policy) {
      handlers.onStatus("Idle");
      return;
    }
    booting = bootEngine({
      host,
      extraArgs: [...(policy.extraArgs ?? [])],
      useUserWads: policy.useUserWads,
      userWads: policy.userWads,
    }).then(() => true);
    let running: boolean;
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
    load: (options) => load(options.url),
    reload: () => load(`doom://${lastMode}`),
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
        await controller.shutdown();
      });
    },
  };
}
